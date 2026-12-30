import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as GestureEnd from "../inline/InkOverlayGestureEnd";
import type * as Reload from "../inline/InkOverlayReload";
import { transformSync } from "esbuild";
import commandsSource from "../commands/RegisterCommands.ts?raw";
import HandwritingPlugin from "../main";
import { InlineInkStore, type InlineInkHost } from "../inline/InlineInkStore";
import { inlineInk, instances, type InkOverlayPlugin } from "../inline/InkOverlay";
import { PageStore } from "../persistence/PageStore";
import { PdfInkStore } from "../pdf/PdfInkStore";
import { applyForkDecision, forkHostFor, listForks, refreshForks, resetForks, scanForForks, type ForkHost, type ForkHostSources } from "../persistence/ForkResolution";
import { findInkOffPage } from "../recover/FindInk";
import { recoverHostFor, recoverRow, RECOVER_WORDS } from "../recover/RecoverInk";
import { REPLACE_WORDS, replaceRow, type ReplaceHost } from "../recover/ReplaceInk";
import { replaceHostFor } from "../recover/ReplaceInkHost";
import { ListingAdapter, lookups, stroke } from "../../test/recover/findHarness";
import { emptyPage, parsePage, serializePage, type ImageData, type PageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { readImageBytes } from "./NoteImageFiles";
import { applyImageChange, imagesPending, insertNoteImages } from "./NoteImageStore";

const F = ".handwriting";
const NOTE = "note.md";
const NOTE_ID = "p1";
const LIVE = `${F}/${NOTE_ID}.json`;
const COPY = `${F}/${NOTE_ID}.conflict-1701.json`;
const IMG: ImageData = { id: "pic", x: 10.25, y: 27.52, width: 20, height: 15, z: 0 };

type Fault = "fails" | "stalls" | "none";

const seen = vi.hoisted(() => ({ ended: [] as string[], handed: [] as string[] }));
vi.mock("../inline/InkOverlayGestureEnd", async (importOriginal) => {
	const real = (await importOriginal()) as typeof GestureEnd;
	return { ...real, endLiveGesturesOn: (path: string) => { seen.ended.push(path); real.endLiveGesturesOn(path); } };
});
vi.mock("../inline/InkOverlayReload", async (importOriginal) => {
	const real = (await importOriginal()) as typeof Reload;
	return { ...real, handOverInk: (pageId: string, ids: Iterable<string>) => { seen.handed.push(pageId); real.handOverInk(pageId, ids); } };
});

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	resetForks();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
});
afterEach(() => {
	inlineInk.handleDelete(NOTE);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	resetForks();
});

function noteStroke(id: string, x = 10): InkStroke {
	const s = stroke(id, x);
	delete s.page;
	return s;
}

function notePage(names: string[]): PageData {
	const p: PageData = emptyPage(NOTE_ID);
	p.surface = "inline";
	p.strokes = names.map((n, i) => noteStroke(n, 10 + 5 * i));
	return p;
}

function pictureCopy(d: ListingAdapter) {
	const source = F + "/trash/" + NOTE_ID + "-5000.json";
	d.dirs.add(F + "/trash");
	d.externalWrite(source, serializePage({ ...notePage(["k1"]), images: [IMG] }));
	const files = d.files as Map<string, string | ArrayBuffer>;
	files.set(F + "/trash/" + NOTE_ID + "+pic.hwi", new Uint8Array([8, 9]).buffer);
	return source;
}

function pageBytes(d: ListingAdapter) {
	return { live: d.files.get(LIVE), copy: d.files.get(COPY) };
}

function expectSavedStrokes(d: ListingAdapter, strokes: InkStroke[]) {
	const expected = { ...notePage([]), strokes };
	const saved = (text: string) => (JSON.parse(text) as { strokes: unknown[] }).strokes;
	expect(saved(d.files.get(LIVE)!)).toEqual(saved(serializePage(expected)));
}

async function sourceRow(d: ListingAdapter, host: ReplaceHost, source = COPY) {
	const list = await findInkOffPage(d, [F], host.lookups);
	const row = list.rows.find(r => r.path === source);
	expect(row?.canPutBack).toBe(true);
	return row!;
}

function idsIn(d: ListingAdapter, path: string): string[] {
	const text = d.files.get(path);
	if (text === undefined) return [];
	return (JSON.parse(text) as { strokes: { id: string }[] }).strokes.map((x) => x.id);
}

async function drain(ms = 800): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms);
	for (let i = 0; i < 60; i++) await vi.advanceTimersByTimeAsync(0);
}

function disk(fault: Fault) {
	const d = new ListingAdapter();
	d.dirs.add(F);
	d.externalWrite(LIVE, serializePage(notePage(["l1"])));
	d.externalWrite(COPY, serializePage(notePage(["k1"])));
	const raw = d.files as unknown as Map<string, string | ArrayBuffer>;
	let land: () => void = () => {};
	let stalled = fault === "stalls";
	const gate = new Promise<void>((done) => (land = () => { stalled = false; done(); }));
	Object.assign(d, {
		async readBinary(p: string) {
			const v = raw.get(p);
			if (v === undefined || typeof v === "string") throw new Error(`ENOENT ${p}`);
			return v.slice(0);
		},
		async appendBinary(p: string, bytes: ArrayBuffer) {
			if (fault === "fails") throw new Error("disk full");
			if (stalled) await gate;
			raw.set(p, bytes.slice(0));
		},
	});
	return { d, land: () => land() };
}

function attach(ink: InlineInkStore, store: PageStore): void {
	ink.attachHost({
		readPageId: (p: string) => (p === NOTE ? NOTE_ID : null),
		claimId: async () => ({ pageId: NOTE_ID }),
		loadSidecar: (id: string) => store.load(id),
		scheduleSidecar: (id: string, p: PageData) => store.schedule(id, p),
		scheduleSidecarNow: (id: string, p: PageData) => store.saveNow(id, p),
		prepareExternalAdoption: (id: string, outgoing: PageData) => store.prepareExternalAdoption(id, outgoing),
		acceptExternalAdoption: (prepared: never) => store.acceptExternalAdoption(prepared),
		sidecarChanged: (pageId: string) => store.externallyChanged(pageId),
		hasQueuedWrite: (pageId: string) => store.hasQueuedWrite(pageId),
		notify: () => {},
	} as never);
}

async function openNote(ink: InlineInkStore, store: PageStore, fault: Fault): Promise<void> {
	await ink.ensureLoaded(NOTE);
	expect(insertNoteImages(ink, ink.captureHistoryIdentity(NOTE), store, [{ image: IMG, bytes: new Uint8Array([9, 3, 7]).buffer }])).not.toBeNull();
	await vi.advanceTimersByTimeAsync(0);
	ink.commit(NOTE, noteStroke("mine", 40));
	await drain(20_000);
	expect(imagesPending(ink.record(NOTE)), "precondition: the picture is saved only with no fault").toBe(fault !== "none");
}

function forkHost(d: ListingAdapter, store: PageStore, ink: InlineInkStore, resolvingDuplicates = new Set<{ path: string }>()): ForkHost & Pick<ForkHostSources, "restoreOpen"> {
	const from = "const host: ForkHost = forkHostFor({";
	const to = "runDetached(\n\t\t\t\t\t(async () => {\n\t\t\t\t\t\tfor (const folder of this.store.inkFolders()) await refreshForks(host, folder);";
	const source = commandsSource.replace(/\r\n/g, "\n");
	const at = source.indexOf(from);
	const end = source.indexOf(to, at);
	expect(at, "the fork host is built in RegisterCommands.ts").toBeGreaterThan(0);
	const js = transformSync(`${source.slice(at, end)}\nreturn host;`, { loader: "ts" }).code;
	const self = {
		resolvingDuplicates,
		app: { vault: { adapter: d, getFileByPath: () => null } },
		store,
		installId: () => "this-device",
		notePathFor: (pageId: string) => (pageId === NOTE_ID ? NOTE : null),
		pdfStore: new PdfInkStore(),
		pdfInk: new Map(),
		pdfIds: new Map(),
	};
	const build = (src: ForkHostSources) => ({ ...forkHostFor(src), restoreOpen: src.restoreOpen });
	return new Function("self", "forkHostFor", "inlineInk", "inkExternallyReloaded", "slidesDeckHolds", js.replace(/\bthis\b/g, "self"))(
		self, build, ink, () => {}, () => false,
	) as ForkHost;
}

async function restoreCopy(d: ListingAdapter, store: PageStore, ink: InlineInkStore) {
	const host = forkHost(d, store, ink);
	const rec = (await scanForForks(host, F)).find((r) => r.incomingPath === COPY);
	expect(rec, "precondition: the window lists the kept copy").toMatchObject({ pageId: NOTE_ID, outgoingPath: LIVE });
	const out = await applyForkDecision(host, rec!, "take-theirs");
	await drain();
	return out;
}

function startOtherRepair(store: PageStore, repairs: Set<{ path: string }>, path: string, paused: Promise<void>): Promise<void> {
	const file = { path, basename: "other" };
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: { vault: { getFileByPath: () => file } },
		store, resolvingDuplicates: repairs, pageIds: { owner: () => "owner.md" },
	});
	const clone = vi.spyOn(store, "clone").mockImplementationOnce(async () => {
		await paused;
		return "exists";
	});
	const operation = plugin.resolveDuplicate(path, "other-page", "owner.md");
	expect(repairs.has(file)).toBe(true);
	expect(clone).toHaveBeenCalledWith("other-page", expect.any(String), expect.any(Function));
	return operation.finally(() => clone.mockRestore());
}

function replaceHost(d: ListingAdapter, store: PageStore, resolvingDuplicates = new Set<{ path: string }>()) {
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: { vault: { adapter: d } }, store, resolvingDuplicates, declaimTimers: new Map(),
		notePathFor: () => NOTE,
		pdfStore: new PdfInkStore(), pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
	});
	const host = replaceHostFor(plugin, lookups({ [NOTE_ID]: [NOTE] }));
	host.confirm = async () => true;
	return host;
}

async function recoveryFixture(
	d: ListingAdapter, store: PageStore, sources: ReplaceHost, created: (path: string) => void,
	opened?: (path: string) => Promise<unknown>, ids?: Map<string, string>,
) {
	const { TFile } = await import("obsidian");
	const { PageIdIndex } = await import("../model/PageIdIndex");
	const { parseMarkdownPage } = await import("../model/MarkdownPage");
	type File = import("obsidian").TFile;
	const byPath = new Map<string, File>();
	const read = (file: File) => {
		const text = d.files.get(file.path);
		if (byPath.get(file.path) !== file || typeof text !== "string") throw new Error("missing created note");
		return text;
	};
	const vault = {
		adapter: d,
		getFileByPath: (path: string) => byPath.get(path) ?? null,
		async create(path: string, text: string) {
			if (d.files.has(path)) throw new Error("occupied path");
			const file = Object.assign(Object.create(TFile.prototype) as File, { path });
			byPath.set(path, file);
			d.externalWrite(path, text);
			created(path);
			return file;
		},
		async process(file: File, apply: (text: string) => string) {
			const input = read(file);
			const output = apply(input);
			if (output !== input) d.externalWrite(file.path, output);
			const id = parseMarkdownPage(read(file)).pageId;
			if (id) ids?.set(file.path, id);
			return output;
		},
	};
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: {
			vault,
			fileManager: { getNewFileParent: () => ({ path: "" }) },
			workspace: {
				getActiveFile: () => null,
				getLeaf: () => ({ openFile: async (file: File) => { read(file); await opened?.(file.path); } }),
			},
			metadataCache: {
				getFileCache(file: File) {
					const id = parseMarkdownPage(read(file)).pageId;
					return id ? { frontmatter: { "handwriting-page-id": id } } : null;
				},
			},
		},
		store, pageIds: new PageIdIndex(), pageIdWatchReady: false, declaimTimers: new Map(),
	});
	const host = recoverHostFor(plugin, sources);
	const claimOther = async (path: string, proposed: string) => {
		if (byPath.has(path) || d.files.has(path)) throw new Error("unexpected claim target");
		byPath.set(path, Object.assign(Object.create(TFile.prototype) as File, { path }));
		d.externalWrite(path, "");
		return plugin.claimNotePageId(path, proposed);
	};
	return { ...host, claimOther, newPageId: () => "fresh", createNote: vi.fn(host.createNote), openNote: vi.fn(host.openNote) };
}

async function verifyFirstClaim(d: ListingAdapter, path: string, mark: string) {
	const { parseMarkdownPage } = await import("../model/MarkdownPage");
	expect(await inlineInk.settle()).toBe(true);
	const id = parseMarkdownPage(d.files.get(path)!).pageId;
	expect(id).toBeTruthy();
	expect(id).not.toBe("fresh");
	expect(inlineInk.record(path)).toMatchObject({ pageId: id, claimInFlight: null, claimFollowUpArmed: false });
	expect(inlineInk.strokes(path)).toEqual([noteStroke(mark)]);
	const cold = new PageStore({ vault: { adapter: d } });
	const page = (await cold.load(id!, { restore: false }))!.data;
	expect(page.strokes.map(s => s.id)).toEqual([mark]);
	expect(page.strokes[0]!.points).toEqual(noteStroke(mark).points);
	expect(page.images).toEqual([]);
	return id;
}

describe("a restore while a note on the page holds a picture not saved yet", () => {

	it.each(["copy", "owner"])("two writable notes, %s first: the repair and the owner's next save keep the chosen ink or the restore refuses", async (first) => {
		const { d } = disk("none");
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		const file = { path: "duplicate.md", basename: "duplicate" };
		let markdown = "---\nhandwriting-page-id: p1\n---\ncopy";
		inlineInk.host!.readPageId = () => NOTE_ID;
		for (const path of first === "copy" ? [file.path, NOTE] : [NOTE, file.path]) {
			await inlineInk.ensureLoaded(path);
			expect(inlineInk.record(path)).toMatchObject({
				pageId: NOTE_ID, load: "yes", duplicateLocked: false, damagedLocked: false,
			});
		}
		let entered!: () => void, resume!: () => void;
		const rewriting = new Promise<void>(resolve => { entered = resolve; });
		const gate = new Promise<void>(resolve => { resume = resolve; });
		const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
		Object.assign(plugin, {
			app: { vault: {
				getFileByPath: () => file,
				process: async (_file: unknown, update: (text: string) => string) => {
					entered();
					await gate;
					markdown = update(markdown);
					return markdown;
				},
			} },
			store, resolvingDuplicates: new Set(), settings: { cameras: {} },
			pageIds: { owner: (id: string) => (id === NOTE_ID ? NOTE : undefined), register: () => {} }, persistOwners: () => {},
		});
		try {
			const repair = plugin.resolveDuplicate(file.path, NOTE_ID, NOTE);
			await Promise.race([rewriting, repair]);
			expect(plugin.resolvingDuplicates.size).toBe(1);
			const before = pageBytes(d);
			const preserve = vi.spyOn(store, "preserve");
			const result = await restoreCopy(d, store, inlineInk);
			const atDecision = pageBytes(d);
			resume();
			await repair;
			const newId = inlineInk.pageIdOf(file.path);
			expect(newId).toBeTruthy();
			expect(newId).not.toBe(NOTE_ID);
			expect(markdown).toContain("handwriting-page-id: " + newId);
			await vi.runAllTimersAsync();
			const extra = noteStroke("next", 66);
			inlineInk.commit(NOTE, extra);
			await vi.runAllTimersAsync();
			expect(await inlineInk.settle()).toBe(true);
			await vi.runAllTimersAsync();
			if (result.kind === "refused") {
				expect(result).toMatchObject({ wrote: false, stillListed: true });
				expect(atDecision).toEqual(before);
				expect(d.files.get(COPY)).toBe(before.copy);
				expect(preserve).not.toHaveBeenCalled();
				expectSavedStrokes(d, [noteStroke("l1"), extra]);
			} else {
				expect(result).toMatchObject({ kind: "applied", wrote: true });
				expectSavedStrokes(d, [noteStroke("k1"), extra]);
			}
		} finally {
			resume();
			inlineInk.handleDelete(file.path);
		}
	});

	it.each(["request", "handover", "fallback"] as const)("a duplicate repair without a loaded copy blocks the %s", async step => {
		const { d } = disk("none");
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		attach(ink, store);
		ink.host!.readPageId = () => NOTE_ID;
		const repairs = new Set<{ path: string }>();
		const start = () => repairs.add({ path: "duplicate.md" });
		const host = forkHost(d, store, ink, repairs);
		const rec = (await scanForForks(host, F)).find(r => r.incomingPath === COPY)!;
		const read = vi.spyOn(host, "read");
		const before = pageBytes(d);
		const preserve = store.preserve.bind(store);
		const swap = vi.spyOn(ink, "restoreRevision");
		if (step === "request") start();
		if (step === "handover") {
			vi.spyOn(store, "preserve").mockImplementationOnce(async (id, tag) => {
				const kept = await preserve(id, tag);
				start();
				return kept;
			});
		}
		if (step === "fallback") swap.mockImplementationOnce(async () => { start(); return null; });
		const result = await applyForkDecision(host, rec, "take-theirs");
		await vi.runAllTimersAsync();
		expect(repairs.size).toBe(1);
		expect(result).toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		if (step === "request") expect(read).not.toHaveBeenCalled();
		if (step !== "fallback") expect(swap).not.toHaveBeenCalled();
		expect(pageBytes(d)).toEqual(before);
	});

	it.each(["request", "safety copy"] as const)("Replace leaves gestures alone after an unresolved claim at the %s", async step => {
		const { d } = disk("none");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host);
		const before = pageBytes(d);
		const end = vi.spyOn(host, "endGestures");
		const other = "unknown.md";
		let release!: () => void;
		const held = new Promise<void>(resolve => { release = resolve; });
		inlineInk.host!.claimId = async () => { await held; return { pageId: "other" }; };
		await inlineInk.ensureLoaded(other);
		const start = () => inlineInk.commit(other, noteStroke("mine"));
		const preserve = store.preserve.bind(store);
		if (step === "request") start();
		else vi.spyOn(store, "preserve").mockImplementationOnce(async (id, tag) => {
			const kept = await preserve(id, tag);
			start();
			return kept;
		});
		try {
			const result = await replaceRow(row, host);
			expect(inlineInk.record(other).claimInFlight).not.toBeNull();
			expect(inlineInk.pageIdOf(other)).toBeNull();
			expect(result.replaced).toBe(false);
			expect(pageBytes(d)).toEqual(before);
			expect(end).toHaveBeenCalledTimes(step === "request" ? 0 : 1);
		} finally {
			release();
			await drain();
			inlineInk.handleDelete(other);
		}
	});

	it.each(["pic", "second", "scratch", "second scratch"])("Replace publishes no companions when a picture starts during the binary read of %s", async id => {
		const { d } = disk("none");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const source = pictureCopy(d);
		const folder = F + "/trash/" + NOTE_ID + "+";
		d.externalWrite(source, serializePage({ ...notePage(["k1"]), images: [IMG, { ...IMG, id: "second", z: 1 }] }));
		const files = d.files as Map<string, string | ArrayBuffer>;
		files.set(folder + "second.hwi", new Uint8Array([4, 5]).buffer);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host, source);
		const before = new Map(files);
		const adapter = d as ListingAdapter & { readBinary(path: string): Promise<ArrayBuffer> };
		const read = adapter.readBinary.bind(d);
		let enter!: () => void, resume!: () => void;
		const reading = new Promise<void>(resolve => { enter = resolve; });
		const gate = new Promise<void>(resolve => { resume = resolve; });
		let scratch = 0;
		vi.spyOn(adapter, "readBinary").mockImplementation(async path => {
			const bytes = await read(path);
			const stop = path.startsWith(F + "/+image-")
				? ++scratch === (id === "scratch" ? 1 : id === "second scratch" ? 2 : 0)
				: path === folder + id + ".hwi";
			if (stop) {
				enter();
				await gate;
			}
			return bytes;
		});
		const decision = replaceRow(row, host);
		expect(await Promise.race([reading, decision])).toBeUndefined();
		expect(insertNoteImages(inlineInk, inlineInk.captureHistoryIdentity(NOTE), store,
			[{ image: { ...IMG, id: "new" }, bytes: new Uint8Array([2]).buffer }], false)).not.toBeNull();
		resume();
		expect((await decision).replaced).toBe(false);
		expect(imagesPending(inlineInk.record(NOTE))).toBe(true);
		expect(files).toEqual(before);
		if (id === "second scratch") {
			expect(applyImageChange(inlineInk.record(NOTE), { before: [...inlineInk.images(NOTE)], after: [] })).toBe(true);
			expect((await replaceRow(row, host)).replaced).toBe(true);
			expect(files.get(F + "/p1+pic.hwi")).toEqual(new Uint8Array([8, 9]).buffer);
			expect(files.get(F + "/p1+second.hwi")).toEqual(new Uint8Array([4, 5]).buffer);
			expectSavedStrokes(d, [noteStroke("k1")]);
		}
	});

	it("Replace keeps a picture delivered after the first rename and reuses the first picture on retry", async () => {
		const { d } = disk("none");
		d.externalWrite(NOTE, "Original note\n");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const source = pictureCopy(d);
		d.externalWrite(source, serializePage({ ...notePage(["k1"]), images: [IMG, { ...IMG, id: "second", z: 1 }] }));
		const files = d.files as Map<string, string | ArrayBuffer>;
		const first = F + "/" + NOTE_ID + "+pic.hwi";
		const second = F + "/" + NOTE_ID + "+second.hwi";
		const original = new Uint8Array([4, 5]).buffer;
		const delivered = new Uint8Array([6, 7]).buffer;
		files.set(F + "/trash/" + NOTE_ID + "+second.hwi", original);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host, source);
		const before = new Map(files);
		const rename = d.rename.bind(d);
		let placed!: () => void, resume!: () => void;
		const ready = new Promise<void>(resolve => { placed = resolve; });
		const gate = new Promise<void>(resolve => { resume = resolve; });
		vi.spyOn(d, "rename").mockImplementation(async (from, to) => {
			await rename(from, to);
			if (to === first) {
				placed();
				await gate;
			}
		});
		const decision = replaceRow(row, host);
		expect(await Promise.race([ready, decision])).toBeUndefined();
		files.set(second, delivered);
		resume();
		expect((await decision).replaced).toBe(false);
		before.set(first, new Uint8Array([8, 9]).buffer);
		before.set(second, delivered);
		expect(files).toEqual(before);

		files.delete(second);
		const write = vi.spyOn(d, "write");
		const append = vi.spyOn(d as ListingAdapter & { appendBinary(path: string, data: ArrayBuffer): Promise<void> }, "appendBinary");
		expect((await replaceRow(row, host)).replaced).toBe(true);
		expect(write.mock.calls.filter(([name]) => name.startsWith(F + "/+image-"))).toHaveLength(1);
		expect(append.mock.calls.map(([, data]) => data)).toEqual([original]);
		expect(files.get(first)).toEqual(before.get(first));
		expect(files.get(second)).toEqual(original);
		expect(files.get(NOTE)).toBe(before.get(NOTE));
		expectSavedStrokes(d, [noteStroke("k1")]);
	});

	it("a note claims the page after the restore found no owner: the first save keeps the restored strokes or the restore was refused", async () => {
		const { d, land } = disk("stalls");
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		attach(ink, store);
		const host = ink.host!;
		host.readPageId = () => null;
		await ink.ensureLoaded(NOTE);
		await store.load(NOTE_ID);
		const live = d.files.get(LIVE);
		const copy = d.files.get(COPY);
		let deliver!: () => void;
		const pending = new Promise<void>((done) => { deliver = done; });
		const order: string[] = [];
		host.loadSidecar = async (id) => {
			order.push("read " + id);
			const page = await store.load(id);
			await pending;
			return page;
		};
		const save = store.saveNow.bind(store);
		vi.spyOn(store, "saveNow").mockImplementation((id, page) => {
			order.push("save " + id);
			return save(id, page);
		});
		const restore = ink.restoreRevision.bind(ink);
		vi.spyOn(ink, "restoreRevision").mockImplementationOnce(async (id, page) => {
			const owner = await restore(id, page);
			if (owner === null) {
				order.push("no owner");
				insertNoteImages(ink, ink.captureHistoryIdentity(NOTE), store, [{ image: IMG, bytes: new Uint8Array([9]).buffer }]);
				ink.commit(NOTE, noteStroke("mine", 40));
			}
			return owner;
		});

		const result = await restoreCopy(d, store, ink);
		expect(order.slice(0, 2)).toEqual(["no owner", "read " + NOTE_ID]);
		expect(ink.record(NOTE).pageId).toBe(NOTE_ID);
		expect(imagesPending(ink.record(NOTE))).toBe(true);
		if (result.kind === "refused") {
			expect(result).toMatchObject({ wrote: false, stillListed: true });
			expect(d.files.get(LIVE)).toBe(live);
			expect(d.files.get(COPY)).toBe(copy);
			expect([...d.files].some(([path, bytes]) => path.startsWith(F + "/trash/") && bytes === live)).toBe(true);
		} else {
			expect(result).toMatchObject({ kind: "applied", wrote: true });
			expect(idsIn(d, LIVE)).toEqual(["k1"]);
		}
		deliver();
		await drain();
		expect(await ink.settle()).toBe(true);
		expect(idsIn(d, LIVE), "the first save after the claim").toEqual([result.kind === "refused" ? "l1" : "k1", "mine"]);
		land();
		await drain();
		if (result.kind === "refused") {
			expect((await restoreCopy(d, store, ink)).kind).toBe("applied");
			expect(idsIn(d, LIVE)).toEqual(["k1"]);
		}
	});

	it.each(["loading", "claiming", "writable"] as const)("Replace refuses a direct save if the note becomes %s after the handover missed it", async (state) => {
		const { d } = disk("none");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host);
		const before = pageBytes(d);
		const restore = inlineInk.restoreRevision.bind(inlineInk);
		let release!: () => void;
		const held = new Promise<void>(resolve => { release = resolve; });
		vi.spyOn(inlineInk, "restoreRevision").mockImplementationOnce(async (id, page) => {
			const owner = await restore(id, page);
			if (owner !== null) return owner;
			if (state === "claiming") {
				inlineInk.host!.readPageId = () => null;
				inlineInk.host!.claimId = async () => { await held; return { pageId: id }; };
				await inlineInk.ensureLoaded(NOTE);
				inlineInk.commit(NOTE, noteStroke("mine", 40));
			} else if (state === "loading") {
				inlineInk.host!.loadSidecar = async key => { await held; return store.load(key); };
				void inlineInk.ensureLoaded(NOTE);
			} else {
				await inlineInk.ensureLoaded(NOTE);
			}
			return null;
		});
		try {
			const result = await replaceRow(row, host);
			const rec = inlineInk.record(NOTE);
			if (state === "claiming") {
				expect(rec.pageId).toBeNull();
				expect(rec.claimInFlight).not.toBeNull();
			} else {
				expect(rec.pageId).toBe(NOTE_ID);
				expect(rec.load).toBe(state === "loading" ? "loading" : "yes");
			}
			expect(result.replaced).toBe(false);
			expect(pageBytes(d)).toEqual(before);
			expect([...d.files].some(([path, bytes]) => path.startsWith(F + "/trash/") && bytes === before.live)).toBe(true);
		} finally {
			release();
			await drain();
		}
	});

	it("Replace refuses an open note with only a picture in memory", async () => {
		const { d } = disk("none");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host);
		const before = new Map(d.files);
		inlineInk.record(NOTE).images = [IMG];
		expect(host.noteHasMemoryInk?.(NOTE_ID)).toBe(true);
		expect((await replaceRow(row, host)).replaced).toBe(false);
		expect(d.files).toEqual(before);
		expect(inlineInk.images(NOTE)).toEqual([IMG]);
	});

	it("Replace carries a picture from the source row to the empty note", async () => {
		const { d } = disk("none");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host, pictureCopy(d));
		expect((await replaceRow(row, host)).replaced).toBe(true);
		expect(d.files.get(F + "/" + NOTE_ID + "+pic.hwi")).toEqual(new Uint8Array([8, 9]).buffer);
		expectSavedStrokes(d, [noteStroke("k1")]);
	});

	it.each(["request", "direct restore"] as const)("refuses at the %s before reading the copy or flushing a queued stroke", async (route) => {
		const { d } = disk("stalls");
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		attach(ink, store);
		await openNote(ink, store, "stalls");
		const host = forkHost(d, store, ink);
		const rec = (await scanForForks(host, F)).find((r) => r.incomingPath === COPY)!;
		ink.commit(NOTE, noteStroke("queued", 60));
		expect(store.hasQueuedWrite(NOTE_ID)).toBe(true);
		const before = pageBytes(d);
		const logAt = d.log.length;
		const read = vi.spyOn(host, "read");
		const preserve = vi.spyOn(store, "preserve");
		if (route === "request") {
			expect(await applyForkDecision(host, rec, "take-theirs")).toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		} else {
			await expect(host.restore!(NOTE_ID, notePage(["k1"]))).rejects.toThrow();
		}
		expect.soft(d.log.slice(logAt), "no writes or renames").toEqual([]);
		expect.soft(read).not.toHaveBeenCalled();
		expect.soft(preserve).not.toHaveBeenCalled();
		expect.soft(store.hasQueuedWrite(NOTE_ID)).toBe(true);
		expect(pageBytes(d)).toEqual(before);
		await drain();
		expect(idsIn(d, LIVE)).toEqual(["l1", "mine", "queued"]);
	});

	it.each(["fails", "stalls", "none"] as const)("the fork command checks the picture before calling the note store, fault %s", async (fault) => {
		const { d } = disk(fault);
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		attach(ink, store);
		await openNote(ink, store, fault);
		const restore = vi.spyOn(ink, "restoreRevision");
		const host = forkHost(d, store, ink);
		const attempt = host.restoreOpen!(NOTE_ID, notePage(["k1"]));
		if (fault === "none") await expect(attempt).resolves.toBe(true);
		else await expect(attempt).rejects.toThrow();
		expect(restore).toHaveBeenCalledTimes(fault === "none" ? 1 : 0);
	});

	it.each(["target read", "safety copy", "picture staging"] as const)("Replace keeps the second pane's selection and files when a picture starts during the %s", async (step) => {
		const { d } = disk("none");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const source = step === "picture staging" ? pictureCopy(d) : COPY;
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host, source);
		const before = [d.files.get(LIVE), d.files.get(source)];
		const loadPage = vi.spyOn(store, "load");
		const end = vi.fn();
		const pane = { filePath: () => NOTE, endLiveGestureForHistory: end } as unknown as InkOverlayPlugin;
		const startPicture = () => {
			expect(insertNoteImages(inlineInk, inlineInk.captureHistoryIdentity(NOTE), store,
				[{ image: { ...IMG, id: "new" }, bytes: new Uint8Array([2]).buffer }], false)).not.toBeNull();
			instances.add(pane);
		};
		if (step === "target read") {
			const read = d.read.bind(d);
			vi.spyOn(d, "read").mockImplementation(async (path) => {
				const bytes = await read(path);
				if (path === LIVE && !instances.has(pane)) startPicture();
				return bytes;
			});
		} else if (step === "safety copy") {
			const preserve = store.preserve.bind(store);
			vi.spyOn(store, "preserve").mockImplementationOnce(async (id, tag) => {
				const kept = await preserve(id, tag);
				startPicture();
				return kept;
			});
		} else {
			const load = store.load.bind(store);
			vi.spyOn(store, "load").mockImplementationOnce(async (id, options) => {
				const loaded = await load(id, options);
				const resolve = store.resolvePath.bind(store);
				vi.spyOn(store, "resolvePath").mockImplementationOnce(async (target) => {
					const path = await resolve(target);
					startPicture();
					return path;
				});
				return loaded;
			});
		}
		seen.handed.length = 0;
		try {
			expect((await replaceRow(row, host)).replaced).toBe(false);
			expect(instances.has(pane)).toBe(true);
			expect(imagesPending(inlineInk.record(NOTE))).toBe(true);
			expect(end).not.toHaveBeenCalled();
			if (step === "target read") expect(loadPage).not.toHaveBeenCalled();
			expect(seen.handed).toEqual([]);
			expect([d.files.get(LIVE), d.files.get(source)]).toEqual(before);
			expect(d.files.has(F + "/" + NOTE_ID + "+pic.hwi")).toBe(false);
		} finally {
			instances.delete(pane);
		}
	});

	it("Replace retries the same row on the same empty note after the failed picture is deleted and keeps the restored strokes on the next save", async () => {
		const { d } = disk("fails");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host);
		const rec = inlineInk.record(NOTE);
		expect(insertNoteImages(inlineInk, inlineInk.captureHistoryIdentity(NOTE), store,
			[{ image: IMG, bytes: new Uint8Array([7]).buffer }])).not.toBeNull();
		await drain(20_000);
		expect(imagesPending(rec)).toBe(true);
		const before = pageBytes(d);
		expect((await replaceRow(row, host)).replaced).toBe(false);
		expect(pageBytes(d)).toEqual(before);
		expect(applyImageChange(rec, { before: [inlineInk.images(NOTE)[0]!], after: [] })).toBe(true);
		inlineInk.save(NOTE);
		await drain();
		expect(imagesPending(rec)).toBe(false);
		expect(inlineInk.record(NOTE)).toBe(rec);
		expect((await replaceRow(row, host)).replaced).toBe(true);
		expect(inlineInk.strokes(NOTE).map(s => s.id)).toEqual(["k1"]);
		inlineInk.commit(NOTE, noteStroke("after", 70));
		await drain();
		expectSavedStrokes(d, [noteStroke("k1"), noteStroke("after", 70)]);
	});

	for (const fault of ["fails", "stalls"] as const) {
		it(`fork surface, picture write ${fault}: refused, file unchanged, copy kept, the note's next save keeps its own strokes`, async () => {
			const { d } = disk(fault);
			const store = new PageStore({ vault: { adapter: d } });
			const ink = new InlineInkStore();
			attach(ink, store);
			await openNote(ink, store, fault);
			const before = pageBytes(d);
			expect(idsIn(d, LIVE), "precondition: the note's own strokes are on disk").toEqual(["l1", "mine"]);
			const out = await restoreCopy(d, store, ink);
			expect(out, "refused, nothing written, the copy still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
			expect(pageBytes(d)).toEqual(before);
			expect(idsIn(d, COPY), "the copy is kept").toEqual(["k1"]);
			expect(ink.strokes(NOTE).map((s) => s.id), "the note keeps its strokes").toEqual(["l1", "mine"]);
			ink.commit(NOTE, noteStroke("after", 70));
			await drain();
			expectSavedStrokes(d, [noteStroke("l1"), noteStroke("mine", 40), noteStroke("after", 70)]);
			expect(d.files.get(COPY)).toBe(before.copy);
		});

		it(`Replace, picture write ${fault}: refused before any hand-over, file unchanged, the note's next save keeps its own strokes`, async () => {
			const { d } = disk(fault);
			const store = new PageStore({ vault: { adapter: d } });
			attach(inlineInk, store);
			await openNote(inlineInk, store, fault);
			const before = pageBytes(d);
			const host = replaceHost(d, store);
			const row = await sourceRow(d, host);
			seen.ended.length = 0;
			seen.handed.length = 0;
			expect((await replaceRow(row, host)).replaced).toBe(false);
			await expect(host.restoreOpen!(NOTE_ID, parsePage(d.files.get(row.path)!, NOTE_ID).data), "Replace's hand-over is refused").rejects.toThrow();
			expect(seen.ended, "no live gesture on the page was ended").toEqual([]);
			expect(seen.handed, "no stroke was handed over").toEqual([]);
			await drain();
			expect(pageBytes(d)).toEqual(before);
			expect(inlineInk.strokes(NOTE).map((s) => s.id), "the note keeps its strokes").toEqual(["l1", "mine"]);
			inlineInk.commit(NOTE, noteStroke("after", 70));
			await drain();
			expectSavedStrokes(d, [noteStroke("l1"), noteStroke("mine", 40), noteStroke("after", 70)]);
			expect(d.files.get(COPY)).toBe(before.copy);
		});
	}

	it("the store's restore asked directly, picture write fails or stalls: it throws, and the note's strokes and file stay", async () => {
		for (const fault of ["fails", "stalls"] as const) {
			const { d } = disk(fault);
			const store = new PageStore({ vault: { adapter: d } });
			const ink = new InlineInkStore();
			attach(ink, store);
			await openNote(ink, store, fault);
			const before = pageBytes(d);
			await expect(ink.restoreRevision(NOTE_ID, notePage(["k1"])), `${fault}: the restore is refused`).rejects.toThrow();
			await drain();
			expect(ink.strokes(NOTE).map((s) => s.id), `${fault}: the note keeps its strokes`).toEqual(["l1", "mine"]);
			expect(pageBytes(d)).toEqual(before);
			ink.handleDelete(NOTE);
		}
	});

	it("control, no fault: the fork surface's restore goes through the note, and its next save keeps the restored page", async () => {
		const { d } = disk("none");
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		attach(ink, store);
		await openNote(ink, store, "none");
		const out = await restoreCopy(d, store, ink);
		expect(out.kind, "the restore went through").not.toBe("refused");
		expect(ink.strokes(NOTE).map((s) => s.id), "the note shows the restored page").toEqual(["k1"]);
		ink.commit(NOTE, noteStroke("after", 70));
		await drain();
		expect(idsIn(d, LIVE), "the next save keeps the restored page").toEqual(["k1", "after"]);
	});

	it("control, no fault: Replace's hand-over goes through the note", async () => {
		const { d } = disk("none");
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await openNote(inlineInk, store, "none");
		seen.ended.length = 0;
		seen.handed.length = 0;
		expect(await replaceHost(d, store).restoreOpen!(NOTE_ID, notePage(["k1"])), "the open note took the page").toBe(true);
		expect(seen.ended, "the note's live gestures were ended").toEqual([NOTE]);
		expect(seen.handed, "the copy's strokes were handed over").toEqual([NOTE_ID]);
		await drain();
		expect(inlineInk.strokes(NOTE).map((s) => s.id)).toEqual(["k1"]);
		expect(idsIn(d, LIVE)).toEqual(["k1"]);
		inlineInk.commit(NOTE, noteStroke("after", 70));
		await drain();
		expectSavedStrokes(d, [noteStroke("k1"), noteStroke("after", 70)]);
	});

	it("once the stalled picture lands, or the failed picture is deleted, the same restore goes through", async () => {
		for (const fault of ["stalls", "fails"] as const) {
			const { d, land } = disk(fault);
			const store = new PageStore({ vault: { adapter: d } });
			const ink = new InlineInkStore();
			attach(ink, store);
			await openNote(ink, store, fault);
			const rec = ink.record(NOTE);
			const before = pageBytes(d);
			expect((await restoreCopy(d, store, ink)).kind).toBe("refused");
			expect(pageBytes(d)).toEqual(before);
			if (fault === "stalls") land();
			else {
				expect(applyImageChange(ink.record(NOTE), { before: [ink.images(NOTE)[0]!], after: [] }), "the picture is deleted").toBe(true);
				ink.save(NOTE);
			}
			await drain();
			expect(imagesPending(ink.record(NOTE)), `precondition (${fault}): no picture waits`).toBe(false);
			const out = await restoreCopy(d, store, ink);
			expect(out.kind, `${fault}: the restore went through`).not.toBe("refused");
			expect(ink.strokes(NOTE).map((s) => s.id), `${fault}: the note shows the restored page`).toEqual(["k1"]);
			expect(idsIn(d, LIVE), `${fault}: the file holds the restored page`).toEqual(["k1"]);
			expect(ink.record(NOTE)).toBe(rec);
			ink.commit(NOTE, noteStroke("after", 70));
			await drain();
			expectSavedStrokes(d, [noteStroke("k1"), noteStroke("after", 70)]);
			ink.handleDelete(NOTE);
			resetForks();
		}
	});
});

describe("restore outcomes after delayed saves", () => {
	const strokes = (text: string) => (JSON.parse(text) as { strokes: unknown[] }).strokes;
	const expected = (...marks: InkStroke[]) => strokes(serializePage({ ...notePage([]), strokes: marks }));

	async function finish(ink: InlineInkStore) {
		await vi.runAllTimersAsync();
		expect(await ink.settle()).toBe(true);
		await vi.runAllTimersAsync();
		expect(vi.getTimerCount()).toBe(0);
	}

	it("a detached claim's first save cannot put the old page back after a successful restore", async () => {
		const { d } = disk("none");
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		attach(ink, store);
		ink.host!.readPageId = () => null;
		await ink.ensureLoaded(NOTE);
		await store.load(NOTE_ID);
		const before = pageBytes(d);
		let enter!: () => void, deliver!: () => void;
		const reading = new Promise<void>(resolve => { enter = resolve; });
		const held = new Promise<void>(resolve => { deliver = resolve; });
		let old: InkStroke[] | undefined;
		ink.host!.loadSidecar = async id => {
			const page = await store.load(id);
			old = page?.data.strokes;
			enter();
			await held;
			return page;
		};
		const mine = noteStroke("mine", 40);
		const restore = ink.restoreRevision.bind(ink);
		vi.spyOn(ink, "restoreRevision").mockImplementationOnce(async (id, page) => {
			const path = await restore(id, page);
			if (path !== null) return path;
			ink.commit(NOTE, mine);
			await reading;
			ink.handleDelete(NOTE);
			return null;
		});
		const result = await restoreCopy(d, store, ink);
		const atDecision = pageBytes(d);
		const landed: string[] = [];
		const rename = d.rename.bind(d);
		vi.spyOn(d, "rename").mockImplementation(async (from, to) => {
			await rename(from, to);
			if (to === LIVE) landed.push(d.files.get(LIVE)!);
		});
		deliver();
		await finish(ink);
		expect(ink.byPath.has(NOTE)).toBe(false);
		expect(old?.map(s => s.id)).toEqual(["l1"]);
		if (result.kind === "refused") {
			expect(atDecision).toEqual(before);
			expect(d.files.get(COPY)).toBe(before.copy);
			expectSavedStrokes(d, [noteStroke("l1"), mine]);
		} else {
			expect(result).toMatchObject({ kind: "applied", wrote: true });
			expect(strokes(atDecision.live!)).toEqual(expected(noteStroke("k1")));
			const chosen = expected(noteStroke("k1"), mine);
			expect({ first: landed.map(strokes)[0], final: strokes(d.files.get(LIVE)!) })
				.toEqual({ first: chosen, final: chosen });
		}
	});

	it("Replace cannot report a second success while a fork is reading a different choice for the same page", async () => {
		const { d } = disk("none");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const source = F + "/trash/" + NOTE_ID + "-5000.json";
		d.dirs.add(F + "/trash");
		const other = serializePage(notePage(["other"]));
		d.externalWrite(source, other);
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const replace = replaceHost(d, store);
		const row = await sourceRow(d, replace, source);
		const fork = forkHost(d, store, inlineInk);
		const rec = (await scanForForks(fork, F)).find(r => r.incomingPath === COPY)!;
		const read = fork.read.bind(fork);
		let enter!: () => void, resume!: () => void;
		const reading = new Promise<void>(resolve => { enter = resolve; });
		const held = new Promise<void>(resolve => { resume = resolve; });
		let reads = 0;
		vi.spyOn(fork, "read").mockImplementation(async path => {
			if (path === COPY && ++reads === 2) { enter(); await held; }
			return read(path);
		});
		const decision = applyForkDecision(fork, rec, "take-theirs");
		expect(await Promise.race([reading, decision])).toBeUndefined();
		const result = await replaceRow(row, replace);
		const during = d.files.get(LIVE)!;
		resume();
		const first = await decision;
		await finish(inlineInk);
		expect({
			fork: first.kind, replaced: result.replaced, retained: d.files.get(source) === other,
			during: strokes(during), final: strokes(d.files.get(LIVE)!),
		}).toEqual({
			fork: "applied", replaced: false, retained: true,
			during: [], final: expected(noteStroke("k1")),
		});
	});

	it("a fork refuses before touching the page while Replace is reading its source", async () => {
		const { d } = disk("none");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const source = F + "/trash/" + NOTE_ID + "-5000.json";
		d.dirs.add(F + "/trash");
		d.externalWrite(source, serializePage(notePage(["other"])));
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const replace = replaceHost(d, store);
		const row = await sourceRow(d, replace, source);
		const fork = forkHost(d, store, inlineInk);
		await refreshForks(fork, F);
		const rec = listForks().find(r => r.incomingPath === COPY)!;
		const before = new Map(d.files);
		const preserve = vi.spyOn(store, "preserve");
		const read = d.read.bind(d);
		let enter!: () => void, resume!: () => void;
		const reading = new Promise<void>(resolve => { enter = resolve; });
		const held = new Promise<void>(resolve => { resume = resolve; });
		vi.spyOn(d, "read").mockImplementation(async path => {
			if (path === source) { enter(); await held; }
			return read(path);
		});
		const first = replaceRow(row, replace);
		expect(await Promise.race([reading, first])).toBeUndefined();
		const forkRead = vi.spyOn(fork, "read");
		const second = await applyForkDecision(fork, rec, "take-theirs");
		const during = new Map(d.files);
		const calls = [forkRead.mock.calls.length, preserve.mock.calls.length];
		resume();
		const result = await first;
		await finish(inlineInk);
		expect(second).toMatchObject({ kind: "refused", wrote: false, stillListed: true, why: "not saved" });
		expect(calls).toEqual([0, 0]);
		expect(during).toEqual(before);
		expect(result.replaced).toBe(true);
		expectSavedStrokes(d, [noteStroke("other")]);
		expect(d.files.get(COPY)).toBe(before.get(COPY));
		expect((await applyForkDecision(fork, rec, "take-theirs")).kind).toBe("applied");
		await finish(inlineInk);
		expectSavedStrokes(d, [noteStroke("k1")]);
	});

	it("Replace leaves an empty note without an id untouched while another note is claiming one", async () => {
		const { d } = disk("none");
		const original = "# Blank\r\n";
		d.externalWrite(NOTE, original);
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		inlineInk.host!.readPageId = () => null;
		const other = "claiming.md";
		let release!: () => void;
		const held = new Promise<void>(resolve => { release = resolve; });
		inlineInk.host!.claimId = async (path, id) => {
			if (path === other) await held;
			else await d.write(path, "---\nhandwriting-page-id: " + id + "\n---\n" + original);
			return { pageId: id };
		};
		await inlineInk.ensureLoaded(NOTE);
		await inlineInk.ensureLoaded(other);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host);
		host.lookups.notesFor = () => [];
		host.openNote = () => ({ path: NOTE, pageId: null });
		const claim = vi.spyOn(host, "claimNoteId");
		inlineInk.commit(other, noteStroke("mine"));
		try {
			expect(inlineInk.record(other).claimInFlight).not.toBeNull();
			expect((await replaceRow(row, host)).replaced).toBe(false);
			expect(d.files.get(NOTE)).toBe(original);
			expect(claim).not.toHaveBeenCalled();
		} finally {
			release();
			await finish(inlineInk);
			inlineInk.handleDelete(other);
		}
	});

	it.each(["fork", "Replace"])("%s refuses while a closed copy's repair has a different cached id", async caller => {
		const { d } = disk("none");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		const file = { path: "closed.md" };
		let cached = NOTE_ID;
		inlineInk.host!.readPageId = path => path === file.path ? cached : NOTE_ID;
		const repairs = new Set([file]);
		expect(inlineInk.host!.readPageId(file.path)).toBe(NOTE_ID);
		expect(inlineInk.byPath.has(file.path)).toBe(false);
		const fork = forkHost(d, store, inlineInk, repairs);
		const replace = replaceHost(d, store, repairs);
		const row = await sourceRow(d, replace);
		const rec = (await scanForForks(fork, F)).find(r => r.incomingPath === COPY)!;
		const end = vi.spyOn(replace, "endGestures");
		const before = new Map(d.files);
		cached = "new-id";
		const restore = async () => caller === "fork"
			? (await applyForkDecision(fork, rec, "take-theirs")).kind === "applied"
			: (await replaceRow(row, replace)).replaced;
		expect(await restore()).toBe(false);
		expect(end).not.toHaveBeenCalled();
		expect(d.files).toEqual(before);
		repairs.clear();
		expect(await restore()).toBe(true);
		expectSavedStrokes(d, [noteStroke("k1")]);
	});

	it("taking the identical page keeps its copy listed if a picture starts during the live read", async () => {
		const { d } = disk("none");
		d.externalWrite(LIVE, d.files.get(COPY)!);
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const fork = forkHost(d, store, inlineInk);
		await refreshForks(fork, F);
		const rec = listForks().find(r => r.incomingPath === COPY)!;
		const before = new Map(d.files);
		const read = fork.read.bind(fork);
		const restore = vi.spyOn(fork, "restore");
		vi.spyOn(fork, "read").mockImplementation(async path => {
			const bytes = await read(path);
			if (path === LIVE && !imagesPending(inlineInk.record(NOTE))) {
				insertNoteImages(inlineInk, inlineInk.captureHistoryIdentity(NOTE), store,
					[{ image: IMG, bytes: new Uint8Array([8]).buffer }], false);
			}
			return bytes;
		});
		const result = await applyForkDecision(fork, rec, "take-theirs");
		expect(imagesPending(inlineInk.record(NOTE))).toBe(true);
		expect(restore).not.toHaveBeenCalled();
		expect(result).toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(d.files).toEqual(before);
		expect(listForks()).toContain(rec);
	});

	it.each([false, true])("Replace refuses before flushing a stroke drawn during target load (picture: %s)", async withPicture => {
		const { d } = disk("none");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host, withPicture ? pictureCopy(d) : COPY);
		const before = new Map(d.files);
		const load = store.load.bind(store);
		const preserve = vi.spyOn(store, "preserve");
		vi.spyOn(store, "load").mockImplementationOnce(async (id, options) => {
			const page = await load(id, options);
			inlineInk.commit(NOTE, noteStroke("drawn", 50));
			return page;
		});
		const out = await replaceRow(row, host);
		expect(out.replaced).toBe(false);
		if (!withPicture && !out.replaced) expect(out.reason).toBe(REPLACE_WORDS.noteHasInk);
		expect.soft(preserve).not.toHaveBeenCalled();
		expect(d.files).toEqual(before);
		await drain();
		expectSavedStrokes(d, [noteStroke("drawn", 50)]);
	});

	it.each(["first rename", "start of the safety copy", "end of the safety copy"])("Replace retries the full picture set after a stroke during the %s", async step => {
		const { d } = disk("none");
		d.externalWrite(NOTE, "Original note\n");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const host = replaceHost(d, store);
		const source = pictureCopy(d);
		const images = [IMG, { ...IMG, id: "second", z: 1 }];
		d.externalWrite(source, serializePage({ ...notePage(["k1"]), images }));
		const files = d.files as Map<string, string | ArrayBuffer>;
		const first = F + "/" + NOTE_ID + "+pic.hwi";
		const second = F + "/" + NOTE_ID + "+second.hwi";
		const other = new Uint8Array([4, 5]).buffer;
		files.set(F + "/trash/" + NOTE_ID + "+second.hwi", other);
		const row = await sourceRow(d, host, source);
		const before = pageBytes(d);
		const sourceBytes = d.files.get(source);
		const draw = () => inlineInk.commit(NOTE, noteStroke("drawn", 50));
		if (step === "first rename") {
			const rename = d.rename.bind(d);
			vi.spyOn(d, "rename").mockImplementation(async (from, to) => {
				await rename(from, to);
				if (to === first) draw();
			});
		} else {
			const preserve = store.preserve.bind(store);
			vi.spyOn(store, "preserve").mockImplementationOnce(async (id, tag) => {
				if (step === "start of the safety copy") draw();
				const copy = await preserve(id, tag);
				if (step === "end of the safety copy") draw();
				return copy;
			});
		}

		expect((await replaceRow(row, host)).replaced).toBe(false);
		const drawn = serializePage({ ...notePage([]), strokes: [noteStroke("drawn", 50)] });
		expect(pageBytes(d)).toEqual(step === "start of the safety copy" ? { ...before, live: drawn } : before);
		expect(d.files.get(source)).toBe(sourceBytes);
		expect([...files.keys()].some(path => path.startsWith(F + "/+image-"))).toBe(false);
		expect(files.get(NOTE)).toBe("Original note\n");
		expect(files.get(first)).toEqual(new Uint8Array([8, 9]).buffer);
		expect(files.get(second)).toEqual(step === "first rename" ? undefined : other);
		await drain();
		expectSavedStrokes(d, [noteStroke("drawn", 50)]);
		inlineInk.applyRemove(NOTE, ["drawn"]);
		await drain();
		expect((await replaceRow(row, host)).replaced).toBe(true);
		expectSavedStrokes(d, [noteStroke("k1")]);
		expect(parsePage(d.files.get(LIVE)!, NOTE_ID).data.images).toEqual(images);
		expect(files.get(first)).toEqual(new Uint8Array([8, 9]).buffer);
		expect(files.get(second)).toEqual(other);
	});

	it.each([
		["claim", "before"], ["repair", "before"], ["claim", "during"], ["repair", "during"],
		["settled claim", "during"],
	])("Recover checks for another note's %s starting %s creation", async (step, when) => {
		const { d } = disk("none");
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		const repairs = new Set<{ path: string }>();
		const sources = replaceHost(d, store, repairs);
		const row = await sourceRow(d, sources, pictureCopy(d));
		const before = new Map(d.files);
		const other = "other.md";
		let release!: () => void;
		const held = new Promise<void>(resolve => { release = resolve; });
		await inlineInk.ensureLoaded(other);
		let operation: Promise<void> | undefined;
		const start = () => {
			if (step === "repair") operation = startOtherRepair(store, repairs, other, held);
			else inlineInk.commit(other, noteStroke("mine"));
		};
		const host = await recoveryFixture(d, store, sources, () => { if (when === "during") start(); });
		inlineInk.host!.claimId = async (path, proposed) => {
			await held;
			return host.claimOther(path, proposed);
		};
		const createNote = host.createNote;
		const create = createNote.getMockImplementation()!;
		if (step === "settled claim") createNote.mockImplementationOnce(async path => {
			const file = await create(path);
			expect(inlineInk.noteRestoreBlock("fresh", repairs)).toBe("claiming");
			release();
			await verifyFirstClaim(d, other, "mine");
			return file;
		});
		try {
			if (when === "before") start();
			const result = await recoverRow(row, host);
			if (step === "settled claim") expect(inlineInk.noteRestoreBlock("fresh", repairs)).toBeNull();
			else expect(inlineInk.noteRestoreBlock("fresh", repairs)).toBe(step === "claim" ? "claiming" : "shared");
			if (when === "during") expect(createNote).toHaveBeenCalledOnce();
			if (when === "before") {
				expect(result.recovered).toBe(false);
				expect.soft(createNote).not.toHaveBeenCalled();
				expect(d.files).toEqual(before);
			} else if (step === "claim") {
				expect(result).toEqual({ recovered: false, reason: RECOVER_WORDS.notFinished });
				expect(host.openNote).not.toHaveBeenCalled();
				expect(inlineInk.record(other).claimInFlight).not.toBeNull();
				expect(inlineInk.record(other).pageId).toBeFalsy();
				expect(d.files.has(F + "/fresh.json")).toBe(false);
				expect(d.files.has(F + "/fresh+pic.hwi")).toBe(false);
				const file = await createNote.mock.results[0]!.value;
				expect(d.files.get(file.path)).toBe("---\nhandwriting-page-id: fresh\n---\n");
				release();
				await verifyFirstClaim(d, other, "mine");
				const cold = new PageStore({ vault: { adapter: d } });
				expect(await cold.load("fresh", { restore: false })).toBeNull();
				for (const [path, bytes] of before) expect(d.files.get(path)).toEqual(bytes);
			} else {
				expect(result).toMatchObject({ recovered: true, pageId: "fresh" });
				expect(host.openNote).toHaveBeenCalledOnce();
				expect(idsIn(d, F + "/fresh.json")).toEqual(["k1"]);
				expect(d.files.get(F + "/fresh+pic.hwi")).toEqual(new Uint8Array([8, 9]).buffer);
				for (const [path, bytes] of before) expect(d.files.get(path)).toEqual(bytes);
				const cold = new PageStore({ vault: { adapter: d } });
				const page = (await cold.load("fresh", { restore: false }))!.data;
				expect(page.strokes.map(s => s.id)).toEqual(["k1"]);
				expect(page.images).toEqual([IMG]);
				expect(await readImageBytes(cold, "fresh", IMG.id)).toEqual(new Uint8Array([8, 9]).buffer);
				if (step === "settled claim") await verifyFirstClaim(d, other, "mine");
			}
		} finally {
			release();
			await operation;
			repairs.clear();
			await drain();
			inlineInk.handleDelete(other);
		}
	});

	it("Replace leaves only the new id after a repair starts during the claim and reuses it on retry", async () => {
		const { d } = disk("none");
		const store = new PageStore({ vault: { adapter: d } });
		const repairs = new Set<{ path: string }>();
		attach(inlineInk, store);
		d.externalWrite(NOTE, "Original note\n");
		const claimed = "---\nhandwriting-page-id: target\n---\nOriginal note\n";
		inlineInk.host!.readPageId = () => d.files.get(NOTE) === claimed ? "target" : null;
		inlineInk.host!.claimId = async path => {
			d.externalWrite(path, claimed);
			repairs.add({ path: "other.md" });
			return { pageId: "target" };
		};
		await inlineInk.ensureLoaded(NOTE);
		const host = replaceHost(d, store, repairs);
		host.lookups = lookups();
		host.openNote = () => ({ path: NOTE, pageId: inlineInk.pageIdOf(NOTE) });
		const row = await sourceRow(d, host, pictureCopy(d));
		const before = new Map(d.files);
		expect((await replaceRow(row, host)).replaced).toBe(false);
		await drain();
		expect(inlineInk.pageIdOf(NOTE)).toBe("target");
		before.set(NOTE, claimed);
		expect(d.files).toEqual(before);

		repairs.clear();
		expect((await replaceRow(row, host)).replaced).toBe(true);
		expect(d.files.get(NOTE)).toBe(claimed);
		expect(idsIn(d, F + "/target.json")).toEqual(["k1"]);
		expect(d.files.get(F + "/target+pic.hwi")).toEqual(new Uint8Array([8, 9]).buffer);
	});

	it.each([true, false])("Picking a kept copy serves its original picture under the live id (copy: %s)", async copy => {
		const pick = async (fault: "none" | "fails") => {
			const { d } = disk(fault);
			const files = d.files as Map<string, string | ArrayBuffer>;
			const original = new Uint8Array([7, 7, 7]).buffer;
			const picture = { ...IMG, id: "kept" };
			const incoming = { ...notePage(["k9"]), pageId: "old", images: [picture] };
			d.externalWrite(F + "/old.json", serializePage(incoming));
			files.set(F + "/old+kept.hwi", original);
			const store = new PageStore({ vault: { adapter: d } });
			const ink = new InlineInkStore();
			attach(ink, store);
			await ink.ensureLoaded(NOTE);
			const moved = await store.keepAsideUnder("old", NOTE_ID, undefined, undefined, copy);
			if (moved.kind !== "moved") throw Error(moved.kind);
			expect(d.files.get(moved.to)).toBe(serializePage(incoming));
			const host = forkHost(d, store, ink);
			const rec = (await scanForForks(host, F)).find(r => r.incomingPath === moved.to);
			expect(rec).toMatchObject({ pageId: NOTE_ID, kept: true });
			const append = vi.spyOn(d as ListingAdapter & { appendBinary(path: string, data: ArrayBuffer): Promise<void> }, "appendBinary");
			const livePicture = F + "/" + NOTE_ID + "+kept.hwi";
			expect(files.has(livePicture)).toBe(false);
			const preserve = store.preserve.bind(store);
			let atWrite: string | ArrayBuffer | undefined;
			vi.spyOn(store, "preserve").mockImplementationOnce(async (id, tag) => {
				atWrite = files.get(livePicture);
				return preserve(id, tag);
			});
			const out = await applyForkDecision(host, rec!, "take-theirs");
			await drain();
			expect(out.kind).toBe("applied");
			expect(files.get(F + "/old+kept.hwi")).toEqual(original);
			expect(idsIn(d, LIVE)).toEqual(["k9"]);
			const page = parsePage(d.files.get(LIVE)!, NOTE_ID).data;
			expect(page.images).toEqual([picture]);
			const served = await readImageBytes(store, NOTE_ID, "kept");
			expect.soft(append).toHaveBeenCalledWith(expect.stringContaining("/+image-"), original);
			expect.soft(served).toEqual(fault === "none" ? original : null);
			expect.soft(atWrite).toEqual(fault === "none" ? original : undefined);
			return d.files.get(LIVE);
		};
		const saved = await pick("none");
		resetForks();
		expect(await pick("fails")).toBe(saved);
	});

	it.each(["stroke", "duplicate lock", "pen down", "timeout"])("Picking a kept copy protects ink during a paused picture read: %s", async event => {
		const { d } = disk("none");
		const id = event === "pen down" ? "pdf-abc" : NOTE_ID;
		const live = F + "/" + id + ".json";
		const copy = F + "/" + id + ".conflict-1701.json";
		const incoming = { ...notePage(["k9"]), pageId: "old", images: [IMG] };
		d.externalWrite(live, serializePage({ ...notePage(["l1"]), pageId: id }));
		d.externalWrite(copy, serializePage(incoming));
		const files = d.files as Map<string, string | ArrayBuffer>;
		files.set(F + "/old+pic.hwi", new Uint8Array([7, 8]).buffer);
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		attach(ink, store);
		await ink.ensureLoaded(NOTE);
		const host = forkHost(d, store, ink);
		const rec = (await scanForForks(host, F)).find(r => r.incomingPath === copy);
		expect(rec).toMatchObject({ pageId: id, kept: true });
		let pause!: () => void, resume!: () => void;
		const paused = new Promise<void>(resolve => { pause = resolve; });
		const gate = new Promise<void>(resolve => { resume = resolve; });
		const adapter = d as ListingAdapter & { readBinary(path: string): Promise<ArrayBuffer> };
		const read = adapter.readBinary.bind(adapter);
		vi.spyOn(adapter, "readBinary").mockImplementationOnce(async path => {
			pause();
			await gate;
			return read(path);
		});
		const before = new Map(files);
		const preserve = vi.spyOn(store, "preserve");
		const decision = applyForkDecision(host, rec!, "take-theirs");
		try {
			expect(await Promise.race([paused, decision]), "the picture read was reached before the decision").toBeUndefined();
			if (event === "timeout") {
				await vi.advanceTimersByTimeAsync(6000);
				expect(await Promise.race([decision, Promise.resolve("stuck")])).toMatchObject({ kind: "applied" });
				expect(idsIn(d, live)).toEqual(["k9"]);
			} else {
				if (event === "stroke") ink.commit(NOTE, noteStroke("drawn", 50));
				if (event === "duplicate lock") host.duplicateLocked = () => true;
				if (event === "pen down") host.pdfPaneBusy = () => true;
				resume();
				expect(await decision).toMatchObject({ kind: "refused", wrote: false, stillListed: true });
				expect(preserve).not.toHaveBeenCalled();
				expect(files).toEqual(before);
			}
		} finally {
			resume();
			await drain();
		}
		expect(files.has(F + "/" + id + "+pic.hwi")).toBe(false);
		if (event === "stroke") expect(idsIn(d, live)).toEqual(["l1", "drawn"]);
	});

	it("Picking a kept copy without pictures leaves the host calls in order", async () => {
		const { d } = disk("none");
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		attach(ink, store);
		await ink.ensureLoaded(NOTE);
		const host = forkHost(d, store, ink);
		const rec = (await scanForForks(host, F)).find(r => r.incomingPath === COPY);
		const calls: string[] = [];
		const watched = new Proxy(host, {
			get(target, key, receiver) {
				const value: unknown = Reflect.get(target, key, receiver);
				if (typeof value !== "function") return value;
				return (...args: unknown[]) => {
					calls.push(String(key));
					return Reflect.apply(value, target, args);
				};
			},
		});
		expect((await applyForkDecision(watched, rec!, "take-theirs")).kind).toBe("applied");
		expect(calls).toEqual([
			"checkNoteRestore", "read", "read", "read", "servedPath", "duplicateLocked",
			"deckHolds", "pdfInkHeld", "restore", "read", "rename",
		]);
	});

	it.each(["occupied", "already live"])("Picking a kept copy leaves existing picture names alone: %s", async state => {
		const { d } = disk("none");
		const incoming = { ...notePage(["k9"]), images: [IMG] };
		d.externalWrite(COPY, serializePage({ ...incoming, pageId: "old" }));
		const files = d.files as Map<string, string | ArrayBuffer>;
		const target = F + "/" + NOTE_ID + "+pic.hwi";
		const existing = new Uint8Array([3, 2, 1]).buffer;
		files.set(F + "/old+pic.hwi", new Uint8Array([7, 8]).buffer);
		if (state === "occupied") files.set(target, existing);
		else d.externalWrite(LIVE, serializePage(incoming));
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		attach(ink, store);
		await ink.ensureLoaded(NOTE);
		const before = files.get(LIVE);
		const read = vi.spyOn(d as ListingAdapter & { readBinary(path: string): Promise<ArrayBuffer> }, "readBinary");
		expect(await restoreCopy(d, store, ink)).toMatchObject({ kind: "applied", wrote: state === "occupied" });
		expect(idsIn(d, LIVE)).toEqual(["k9"]);
		if (state === "occupied") {
			expect(files.get(target)).toEqual(existing);
		} else {
			expect(read).not.toHaveBeenCalled();
			expect(files.get(LIVE)).toBe(before);
			expect(files.has(target)).toBe(false);
		}
	});

	it("Replace writes no pictures when the target gains ink during the load", async () => {
		const { d } = disk("none");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const source = pictureCopy(d);
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host, source);
		const load = store.load.bind(store);
		const live = serializePage(notePage(["arrived"]));
		vi.spyOn(store, "load").mockImplementationOnce(async (id, options) => {
			const page = await load(id, options);
			d.externalWrite(LIVE, live);
			return page;
		});
		const before = new Map(d.files);
		before.set(LIVE, live);
		const write = vi.spyOn(d, "write");
		expect((await replaceRow(row, host)).replaced).toBe(false);
		expect(d.files).toEqual(before);
		expect(write.mock.calls.filter(([name]) => name.startsWith(F + "/+image-"))).toHaveLength(0);
	});

	it("a failed page write keeps the old safety copy and the chosen ink after retry and a later stroke", async () => {
		const { d } = disk("none");
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		attach(ink, store);
		await ink.ensureLoaded(NOTE);
		const host = forkHost(d, store, ink);
		const rec = (await scanForForks(host, F)).find(r => r.incomingPath === COPY)!;
		const before = pageBytes(d);
		const write = d.write.bind(d);
		let faults = 0;
		let copied = false;
		vi.spyOn(d, "write").mockImplementation(async (path, text) => {
			if (path === store.saveTmpFor(LIVE) && !faults) {
				copied = [...d.files].some(([name, bytes]) => name.startsWith(F + "/trash/") && bytes === before.live);
				faults++;
				throw new Error("disk full");
			}
			await write(path, text);
		});
		const result = await applyForkDecision(host, rec, "take-theirs");
		const atDecision = pageBytes(d);
		await finish(ink);
		const afterRetry = d.files.get(LIVE)!;
		const next = noteStroke("next", 55);
		ink.commit(NOTE, next);
		await finish(ink);
		expect({ faults, copied }).toEqual({ faults: 1, copied: true });
		expect(result).toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(atDecision).toEqual(before);
		expect(d.files.get(COPY)).toBe(before.copy);
		expect(strokes(afterRetry)).toEqual(expected(noteStroke("k1")));
		expectSavedStrokes(d, [noteStroke("k1"), next]);
		expect([...d.files].some(([name, bytes]) => name.startsWith(F + "/trash/") && bytes === before.live)).toBe(true);
		expect((await scanForForks(host, F)).some(r => r.incomingPath === COPY)).toBe(true);
	});

	it.fails("choosing a copy with matching strokes keeps its font reference and picture fields after the next save", async () => {
		const { d } = disk("none");
		const revision = (fontRefPx: number, value: string) => serializePage({
			...notePage(["same"]), fontRefPx, images: [IMG], unknownByObject: { pic: { extension: value } },
		});
		d.externalWrite(LIVE, revision(16, "live"));
		d.externalWrite(COPY, revision(24, "chosen"));
		const files = d.files as Map<string, string | ArrayBuffer>;
		files.set(F + "/" + NOTE_ID + "+pic.hwi", new Uint8Array([4, 7]).buffer);
		const fields = (text: string) => {
			const page = JSON.parse(text) as { fontRefPx: number; images: { extension: string }[] };
			return [page.fontRefPx, page.images[0]?.extension];
		};
		const chosen = fields(d.files.get(COPY)!);
		expect(chosen).toEqual([24, "chosen"]);
		expect(fields(d.files.get(LIVE)!)).toEqual([16, "live"]);
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		attach(ink, store);
		await ink.ensureLoaded(NOTE);
		const result = await restoreCopy(d, store, ink);
		await finish(ink);
		const atDecision = fields(d.files.get(LIVE)!);
		const next = noteStroke("next", 60);
		ink.commit(NOTE, next);
		await finish(ink);
		expectSavedStrokes(d, [noteStroke("same"), next]);
		expect({ kind: result.kind, wrote: result.wrote, atDecision, final: fields(d.files.get(LIVE)!) })
			.toEqual({ kind: "applied", wrote: true, atDecision: chosen, final: chosen });
	});
});

describe("restore pending proofs", () => {
	const beside = F + "/p1+pic.hwi";
	const fallback = "handwriting/p1+pic.hwi";
	const incoming = F + "/old+pic.hwi";
	const A = [1, 2, 3];
	const B = [4, 5, 6];
	type BinaryDisk = ListingAdapter & {
		readBinary(path: string): Promise<ArrayBuffer>;
		appendBinary(path: string, bytes: ArrayBuffer): Promise<void>;
	};

	function bytes(value: string | ArrayBuffer | null | undefined) {
		return value && typeof value !== "string" ? Array.from(new Uint8Array(value)) : null;
	}

	async function cold(d: ListingAdapter, id = NOTE_ID, safety?: string) {
		const copy = disk("none").d;
		copy.files.clear();
		for (const dir of d.dirs) copy.dirs.add(dir);
		for (const [path, data] of d.files as Map<string, string | ArrayBuffer>) {
			if (typeof data === "string") copy.externalWrite(path, data);
			else (copy.files as Map<string, string | ArrayBuffer>).set(path, data.slice(0));
		}
		const store = new PageStore({ vault: { adapter: copy } });
		if (safety) store.resolved.set(id, safety);
		const page = safety ? parsePage(await copy.read(safety), id).data : (await store.load(id, { restore: false }))?.data;
		const picture = page?.images[0];
		return {
			strokes: page?.strokes.map(s => s.id) ?? [],
			images: page?.images ?? [],
			served: picture ? bytes(await readImageBytes(store, id, picture.id)) : null,
		};
	}

	function pictured(...strokes: string[]) {
		return { strokes, images: [IMG], served: A };
	}

	function pausePoint() {
		let reached!: () => void, resume!: () => void;
		const paused = new Promise<void>(resolve => { reached = resolve; });
		const gate = new Promise<void>(resolve => { resume = resolve; });
		return { paused, resume, wait: () => { reached(); return gate; } };
	}

	async function kept(source: string, other: number[], ids: string[] = ["pic"]) {
		const d = disk("none").d as BinaryDisk;
		d.dirs.add("handwriting");
		d.externalWrite(LIVE, serializePage({ ...notePage(["L"]), images: [IMG] }));
		d.externalWrite(COPY, serializePage({ ...notePage(["K"]), pageId: "old", images: ids.map((id, z) => ({ ...IMG, id, z })) }));
		const files = d.files as Map<string, string | ArrayBuffer>;
		files.set(source, new Uint8Array(A).buffer);
		files.set(incoming, new Uint8Array(other).buffer);
		if (ids.length > 1) {
			files.set(F + "/old+middle.hwi", new Uint8Array([7, 8]).buffer);
			files.set(F + "/old+last.hwi", new Uint8Array([9, 10]).buffer);
		}
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		attach(ink, store);
		const host = forkHost(d, store, ink);
		const rec = (await scanForForks(host, F)).find(r => r.incomingPath === COPY);
		expect(rec).toMatchObject({ pageId: NOTE_ID, kept: true });
		expect(await cold(d)).toEqual(pictured("L"));
		expect(files.has(beside)).toBe(source === beside);
		expect([...files.keys()].some(p => p.startsWith(F + "/trash/"))).toBe(false);
		return { d, files, store, ink, host, rec: rec! };
	}

	it("an image arriving in the prior folder during append stays visible in the page and its copy", async () => {
		const { d, files, host, rec } = await kept(fallback, B);
		files.delete(fallback);
		const append = d.appendBinary.bind(d);
		let delivered = false;
		vi.spyOn(d, "appendBinary").mockImplementationOnce(async (path, data) => {
			await append(path, data);
			files.set(fallback, new Uint8Array(A).buffer);
			delivered = true;
			expect(await cold(d)).toEqual(pictured("L"));
		});
		const out = await applyForkDecision(host, rec, "take-theirs");
		expect(delivered).toBe(true);
		expect(out).toMatchObject({ kind: "applied", wrote: true });
		expect(bytes(files.get(fallback))).toEqual(A);
		expect(bytes(files.get(incoming))).toEqual(B);
		const copies = [...files.keys()].filter(path => path.endsWith("-restore.json"));
		expect.soft(await cold(d)).toEqual(pictured("K"));
		expect.soft(await Promise.all(copies.map(path => cold(d, NOTE_ID, path)))).toEqual([pictured("L")]);
	});

	for (const open of [true, false]) {
		const steps = ["preserve", "last gesture", "owner before load", "owner at handover", "read error", "clean"];
		if (!open) steps.push("declined", "fallback owner", "fallback read error");
		it.each(steps)("strokes-only Replace in a " + (open ? "loaded" : "closed") + " note at %s", async step => {
			const { d } = disk("none");
			const empty = serializePage(notePage([])), arriving = serializePage(notePage(["synced"]));
			d.externalWrite(LIVE, empty);
			d.externalWrite(NOTE, "Original note\n");
			const source = d.files.get(COPY)!;
			const store = new PageStore({ vault: { adapter: d } });
			attach(inlineInk, store);
			const host = replaceHost(d, store);
			const row = await sourceRow(d, host);
			if (open) await inlineInk.ensureLoaded(NOTE);
			expect(await store.resolvePath(NOTE_ID)).toBe(LIVE);
			const arrive = () => {
				const before = store.fileMark(NOTE_ID);
				d.externalWrite(LIVE, arriving);
				expect(store.fileMark(NOTE_ID)).toBe(before);
			};
			let owner = NOTE, ends = 0, safety: string | null = null;
			let failed = false, handed = false, declined = false;
			host.pathForNote = () => owner;
			const end = host.endGestures.bind(host);
			host.endGestures = async id => {
				await end(id);
				ends++;
				if (ends === 1 && step === "owner before load") owner = "Other.md";
				if (ends === 2 && step === "last gesture") arrive();
			};
			const preserve = store.preserve.bind(store);
			vi.spyOn(store, "preserve").mockImplementationOnce(async (id, tag) => {
				safety = await preserve(id, tag);
				expect(d.files.get(safety!)).toBe(empty);
				if (step === "preserve") arrive();
				return safety;
			});
			const take = host.restoreOpen!.bind(host);
			host.restoreOpen = async (id, data, ask) => {
				if (step === "owner at handover") owner = "Other.md";
				handed = !!await take(id, data, ask);
				declined = !handed;
				if (declined && step === "declined") arrive();
				if (declined && step === "fallback owner") owner = "Other.md";
				return handed;
			};
			const read = d.read.bind(d);
			vi.spyOn(d, "read").mockImplementation(async p => {
				if (p === LIVE && !failed && ((step === "read error" && safety) || (step === "fallback read error" && declined))) {
					failed = true;
					throw new Error("unreadable");
				}
				return read(p);
			});
			const save = vi.spyOn(store, "saveNow");
			seen.handed.length = 0;
			const result = await replaceRow(row, host);
			const success = step === "clean";
			const synced = step === "preserve" || step === "last gesture" || step === "declined";
			const fallback = step === "declined" || step.startsWith("fallback");
			expect.soft(result.replaced).toBe(success);
			expect.soft(handed).toBe(success && open);
			expect.soft(declined).toBe(!open && (success || fallback));
			expect.soft(seen.handed).toEqual(success || fallback ? [NOTE_ID] : []);
			expect.soft(failed).toBe(step.endsWith("read error"));
			expect.soft(save).toHaveBeenCalledTimes(success ? 1 : 0);
			expect.soft(d.files.get(NOTE)).toBe("Original note\n");
			expect.soft(d.files.get(success ? COPY + ".put-back" : COPY)).toBe(source);
			const listed = (await findInkOffPage(d, [F], host.lookups)).rows.some(r => r.path === COPY && r.canPutBack);
			expect.soft(listed).toBe(!success);
			if (step !== "owner before load") expect.soft(d.files.get(safety!)).toBe(empty);
			const wanted = success ? source : synced ? arriving : empty;
			expect.soft(d.files.get(LIVE)).toBe(wanted);
			const expected = parsePage(wanted, NOTE_ID).data.strokes;
			expect.soft(await cold(d)).toEqual({ strokes: expected.map(s => s.id), images: [], served: null });
			const fresh = new InlineInkStore();
			attach(fresh, new PageStore({ vault: { adapter: d } }));
			await fresh.ensureLoaded(NOTE);
			expect.soft(fresh.strokes(NOTE)).toEqual(expected);
		});
	}

	function replica(d: ListingAdapter) {
		const copy = disk("none").d;
		copy.files.clear();
		for (const dir of d.dirs) copy.dirs.add(dir);
		for (const [p, v] of d.files as Map<string, string | ArrayBuffer>) {
			(copy.files as Map<string, string | ArrayBuffer>).set(p, typeof v === "string" ? v : v.slice(0));
		}
		for (const [p, t] of d.mtimes) copy.mtimes.set(p, t);
		return copy;
	}

	async function reopenNote(d: ListingAdapter) {
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		attach(ink, store);
		await ink.ensureLoaded(NOTE);
		return { store, ink };
	}

	async function finishDrawing(ink: InlineInkStore, store: PageStore) {
		await drain(1500);
		await ink.settle();
		await store.flush();
		await drain();
		expect(store.hasQueuedWrite(NOTE_ID)).toBe(false);
	}

	async function recoverOffered(d: ListingAdapter, incoming: string, outgoing: string) {
		const { ForkResolutionModal } = await import("../persistence/ForkResolutionModal");
		const { store, ink } = await reopenNote(d);
		const host = forkHost(d, store, ink);
		resetForks();
		await refreshForks(host, F);
		class Element {
			disabled = false;
			click?: () => void;
			empty() {}
			createDiv() { return new Element(); }
			createEl() { return new Element(); }
			addEventListener(key: string, callback: () => void) { if (key === "click") this.click = callback; }
			setAttribute(key: string) { if (key === "disabled") this.disabled = true; }
			removeAttribute(key: string) { if (key === "disabled") this.disabled = false; }
		}
		const modal = Object.create(ForkResolutionModal.prototype) as InstanceType<typeof ForkResolutionModal>;
		Object.assign(modal, { host, contentEl: new Element() });
		const wire = vi.spyOn(modal as unknown as {
			wire(all: Element[], button: Element, rec: { incomingPath: string }, decision: string): void;
		}, "wire");
		await modal.onOpen();
		const offered = wire.mock.calls.filter(([, , rec, decision]) => decision === "take-theirs" && d.files.get(rec.incomingPath) === incoming);
		expect(offered, "exact synced bytes offered, not the unrelated k1 copy").toHaveLength(1);
		const [, button, rec] = offered[0]!;
		expect(button.disabled).toBe(false);
		button.click!();
		await finishDrawing(ink, store);
		const wanted = parsePage(incoming, NOTE_ID).data.strokes;
		expect(ink.strokes(NOTE)).toEqual(wanted);
		expect((await reopenNote(replica(d))).ink.strokes(NOTE)).toEqual(wanted);
		expect((await scanForForks(host, F)).map(r => r.incomingPath)).not.toContain(rec.incomingPath);
		expect([...d.files.values()]).toContain(outgoing);
	}

	for (const reload of [false, true]) {
		const phases = ["first", "transfer", "preserved", "last", "inside read", "same time", "scratch", "carrier"];
		it.each(phases)("next stroke " + (reload ? "after reload" : "without reload") + " when sync arrives at %s", async phase => {
			const { d } = disk("none");
			const empty = serializePage(notePage([])), synced = serializePage(notePage(["synced"]));
			const interrupted = phase === "scratch" || phase === "carrier";
			if (interrupted) d.files.delete(LIVE);
			else d.externalWrite(LIVE, empty);
			d.externalWrite(NOTE, "Original note\n");
			const store = new PageStore({ vault: { adapter: d } });
			attach(inlineInk, store);
			await inlineInk.ensureLoaded(NOTE);
			const original = pictureCopy(d), source = d.files.get(original);
			const host = replaceHost(d, store);
			const row = await sourceRow(d, host, original);
			const record = inlineInk.record(NOTE);
			expect(inlineInk.strokes(NOTE)).toEqual([]);
			const loads = vi.spyOn(store, "load");
			let ends = 0, arrivals = 0, safety: string | null = null;
			const arrive = () => {
				arrivals++;
				const time = d.mtimes.get(LIVE)!;
				if (phase === "scratch") d.externalWrite(store.tmpFor(LIVE), synced);
				else if (phase === "carrier") d.externalWrite(store.carrierFor(LIVE), JSON.stringify({ flushBase: null, page: JSON.parse(synced) }));
				else d.externalWrite(LIVE, synced);
				if (phase === "same time") d.mtimes.set(LIVE, time);
			};
			const end = host.endGestures.bind(host);
			host.endGestures = async id => {
				await end(id);
				ends++;
				if (ends === 1 && (phase === "first" || phase === "same time" || interrupted)) arrive();
				if (ends === 2 && phase === "last") arrive();
			};
			const read = d.read.bind(d);
			const reads = vi.spyOn(d, "read").mockImplementation(async p => {
				const value = await read(p);
				if (ends === 1 && phase === "inside read" && !arrivals && p === LIVE) arrive();
				return value;
			});
			const files = d as BinaryDisk, append = files.appendBinary.bind(d);
			vi.spyOn(files, "appendBinary").mockImplementationOnce(async (p, data) => {
				await append(p, data);
				if (phase === "transfer") arrive();
			});
			const preserve = store.preserve.bind(store);
			vi.spyOn(store, "preserve").mockImplementationOnce(async (id, tag) => {
				safety = await preserve(id, tag);
				if (phase === "preserved") arrive();
				return safety;
			});
			const local = noteStroke("local", 80);
			const result = await replaceRow(row, host);
			const refused = d.files.get(LIVE), n = reads.mock.calls.length, count = loads.mock.calls.length;
			const before = inlineInk.strokes(NOTE).slice();
			const writer = reload ? await reopenNote(d) : { store, ink: inlineInk };
			if (!reload) {
				expect(writer.ink.record(NOTE)).toBe(record);
				expect(reads.mock.calls).toHaveLength(n);
				expect(loads.mock.calls).toHaveLength(count);
			}
			writer.ink.commit(NOTE, local);
			await finishDrawing(writer.ink, writer.store);
			expect(result.replaced).toBe(false);
			expect(arrivals).toBe(1);
			expect(before).toEqual([]);
			expect(refused).toBe(synced);
			expect(!!safety).toBe(phase === "last" || phase === "preserved");
			if (safety) expect(d.files.get(safety)).toBe(empty);
			expect(d.files.get(original)).toBe(source);
			expect((await findInkOffPage(replica(d), [F], host.lookups)).rows.map(r => r.path)).toContain(original);
			const saved = d.files.get(LIVE)!;
			const expected = serializePage({ ...notePage([]), strokes: [...(reload ? notePage(["synced"]).strokes : []), local] });
			expect(parsePage(saved, NOTE_ID).data.strokes).toEqual(parsePage(expected, NOTE_ID).data.strokes);
			expect((await reopenNote(replica(d))).ink.strokes(NOTE)).toEqual(parsePage(saved, NOTE_ID).data.strokes);
			if (!reload) await recoverOffered(replica(d), synced, saved);
		});
	}

	it.each(["clean", "pending", "changed mark", "both homes", "scratch", "carrier", "late live", "late mark", "fleeting ink", "owner", "failed read"])("closed note inspection with %s", async phase => {
		const { d } = disk("none");
		const empty = serializePage(notePage([])), synced = serializePage(notePage(["synced"]));
		d.externalWrite(LIVE, empty);
		const source = d.files.get(COPY);
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		const host = replaceHost(d, store), row = await sourceRow(d, host);
		const save = vi.spyOn(store, "saveNow");
		const load = store.load.bind(store);
		let inspecting = false, changed = false;
		const late = phase === "late live" || phase === "late mark";
		const scratch = store.saveTmpFor(LIVE), carrier = store.carrierFor(LIVE);
		vi.spyOn(store, "load").mockImplementationOnce(async (id, options) => {
			inspecting = true;
			if (late) d.files.delete(LIVE);
			if (phase === "both homes") d.externalWrite("handwriting/" + NOTE_ID + ".json", synced);
			if (phase === "scratch" || late) d.externalWrite(scratch, synced);
			if (phase === "carrier") d.externalWrite(carrier, JSON.stringify({ flushBase: null, page: JSON.parse(synced) }));
			if (phase === "pending") store.schedule(id, notePage(["pending"]));
			try { return await load(id, options); }
			finally { inspecting = false; }
		});
		const read = d.read.bind(d);
		vi.spyOn(d, "read").mockImplementation(async p => {
			const value = await read(p);
			if (inspecting && p === (late ? scratch : LIVE) && !changed) {
				changed = true;
				if (phase === "owner") host.pathForNote = () => "Different.md";
				if (phase === "failed read") throw new Error("read");
				if (phase === "fleeting ink") return synced;
				if (phase === "changed mark" || phase === "late mark") store.schedule(NOTE_ID, notePage(["pending"]));
				if (phase === "late live") d.externalWrite(LIVE, serializePage(notePage(["competitor"])));
			}
			return value;
		});
		const result = await replaceRow(row, host);
		if (phase === "clean") {
			expect(result.replaced).toBe(true);
			expect(save).toHaveBeenCalledTimes(1);
			expect(d.files.get(LIVE)).toBe(source);
			expect([...d.files.keys()].filter(p => p.includes(".conflict-"))).toEqual([COPY + ".put-back"]);
			expect(d.files.get(COPY + ".put-back")).toBe(source);
			return;
		}
		expect(result.replaced).toBe(false);
		expect(save).not.toHaveBeenCalled();
		expect(d.files.get(COPY)).toBe(source);
		expect(d.files.get(LIVE)).toBe(phase === "late live" ? serializePage(notePage(["competitor"])) : late ? undefined : empty);
		if (late || phase === "scratch") expect(d.files.get(scratch)).toBe(synced);
		if (phase === "carrier") expect(d.files.has(carrier)).toBe(true);
		if (phase === "pending" || phase.endsWith("mark")) expect(store.latestUnlanded(NOTE_ID)).toEqual(notePage(["pending"]));
		if (phase === "both homes") expect(d.files.get("handwriting/" + NOTE_ID + ".json")).toBe(synced);
	});

	it.each(["after absence", "rename", "preserve", "between members", "still missing", "adjacent competitor"])(
		"a placed image protects its missing bytes at %s", async phase => {
			const ids = ["middle", "pic", "last"];
			const { d, files, store, host, rec } = await kept(fallback, B, ids);
			files.delete(fallback);
			const live = files.get(LIVE), mark = store.fileMark(NOTE_ID);
			const before = new Map(files);
			const moved: string[] = [];
			let staged = false, delivered = false, checked = 0;
			const deliver = () => {
				expect(store.fileMark(NOTE_ID)).toBe(mark);
				expect(files.get(LIVE)).toBe(live);
				files.set(phase === "adjacent competitor" ? beside : fallback, new Uint8Array(A).buffer);
				delivered = true;
			};
			const append = d.appendBinary.bind(d), exists = d.exists.bind(d);
			vi.spyOn(d, "appendBinary").mockImplementation(async (path, data) => {
				await append(path, data);
				if (bytes(data)?.[0] === B[0]) {
					expect(bytes(files.get(path))).toEqual(B);
					staged = true;
				}
			});
			vi.spyOn(d, "exists").mockImplementation(async path => {
				const found = await exists(path);
				if (staged && path === beside) checked++;
				if (staged && path === fallback && checked === 2 && !delivered && ["after absence", "adjacent competitor"].includes(phase)) {
					expect(found).toBe(false);
					deliver();
				}
				return found;
			});
			const move = d.rename.bind(d);
			let preserving = false;
			vi.spyOn(d, "rename").mockImplementation(async (p, q) => {
				if (!preserving && q.endsWith(".hwi")) {
					moved.push(q);
					if (phase === "rename" && q.endsWith("+last.hwi")) deliver();
				}
				await move(p, q);
				if (phase === "between members" && q === F + "/p1+middle.hwi") deliver();
			});
			const preserve = store.preserve.bind(store);
			vi.spyOn(store, "preserve").mockImplementationOnce(async (id, tag) => {
				preserving = true;
				if (phase === "preserve") deliver();
				return preserve(id, tag);
			});
			const result = await applyForkDecision(host, rec, "take-theirs");
			const pristine = new Map(files);
			const copies = [...files.keys()].filter(p => p.endsWith("-restore.json"));
			const expected = delivered ? A : null;
			expect(result).toMatchObject({ kind: "applied", wrote: true });
			expect(staged).toBe(true);
			expect(delivered).toBe(phase !== "still missing");
			expect.soft(moved).toEqual([F + "/p1+middle.hwi", F + "/p1+last.hwi"]);
			expect.soft(bytes(pristine.get(beside))).not.toEqual(B);
			expect.soft(bytes(pristine.get(incoming))).toEqual(B);
			expect(pristine.get(incoming)).toEqual(before.get(incoming));
			if (delivered) expect(bytes(pristine.get(phase === "adjacent competitor" ? beside : fallback))).toEqual(A);
			for (const id of ["middle", "last"]) expect(pristine.get(F + "/p1+" + id + ".hwi")).toEqual(before.get(F + "/old+" + id + ".hwi"));
			expect(copies.map(p => pristine.get(p))).toEqual([live]);
			const copy = await cold(replica(d), NOTE_ID, copies[0]);
			expect.soft(copy).toEqual({ ...pictured("L"), served: expected });
			const fresh = await reopenNote(replica(d));
			const restored = parsePage(pristine.get(LIVE) as string, NOTE_ID).data;
			expect(restored.images).toEqual(ids.map((id, z) => ({ ...IMG, id, z })));
			expect(fresh.ink.strokes(NOTE)).toEqual(restored.strokes);
			expect.soft(bytes(await readImageBytes(fresh.store, NOTE_ID, "pic"))).toEqual(expected);
			fresh.ink.commit(NOTE, noteStroke("next", 80));
			await finishDrawing(fresh.ink, fresh.store);
			expect.soft(bytes(await readImageBytes(fresh.store, NOTE_ID, "pic"))).toEqual(expected);
			expect(files).toEqual(pristine);
		});

	it.each(["other pane", "same path replaced"])("second erase end with an identical save by %s", async phase => {
		const { d } = disk("none");
		const empty = notePage([]), text = serializePage(empty);
		d.externalWrite(LIVE, text);
		d.externalWrite(NOTE, "Original note\n");
		const source = d.files.get(COPY);
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const first = inlineInk.record(NOTE);
		const peer = new InlineInkStore();
		attach(peer, store);
		await peer.ensureLoaded(NOTE);
		expect(peer.record(NOTE)).not.toBe(first);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host);
		const end = host.endGestures.bind(host);
		let ends = 0;
		const history: unknown[] = [];
		host.endGestures = async id => {
			await end(id);
			ends++;
			const count = store.scheduled.get(id) ?? 0;
			const earlier = store.fileMark(id);
			if (ends === 2 && phase === "same path replaced") {
				inlineInk.byPath.delete(NOTE);
				await inlineInk.ensureLoaded(NOTE);
			}
			const author = ends === 1 || phase === "same path replaced" ? inlineInk : peer;
			const writer = author.record(NOTE);
			expect(writer.pageId).toBe(id);
			await author.host!.scheduleSidecarNow!(id, structuredClone(empty));
			expect(store.scheduled.get(id)).toBe(count + 1);
			expect(d.files.get(LIVE)).toBe(text);
			history.push({ id, count, earlier, after: store.fileMark(id), original: writer === first, owner: host.pathForNote?.(id) });
		};
		const result = await replaceRow(row, host);
		const snapshot = replica(d);
		inlineInk.commit(NOTE, noteStroke("after", 90));
		await finishDrawing(inlineInk, store);
		expect(ends).toBe(2);
		expect(inlineInk.record(NOTE) === first).toBe(phase === "other pane");
		expect(inlineInk.record(NOTE).pageId).toBe(NOTE_ID);
		console.info("SECOND_END", JSON.stringify({ phase, history, result, saved: snapshot.files.get(LIVE), next: d.files.get(LIVE) }));
		expect.soft(result.replaced).toBe(false);
		expect.soft(result).toEqual({ replaced: false, reason: REPLACE_WORDS.noteHasInk });
		expect.soft([...snapshot.files].filter(([p]) => p.endsWith("-restore.json")).map(([, v]) => v)).toEqual([text]);
		expect.soft(snapshot.files.get(LIVE)).toBe(text);
		expect.soft(snapshot.files.get(COPY)).toBe(source);
		expect.soft((await offeredCopies(replica(snapshot)))).toContain(COPY);
		const next = serializePage({ ...empty, strokes: [noteStroke("after", 90)] });
		expect.soft((await reopenNote(replica(d))).ink.strokes(NOTE)).toEqual(parsePage(next, NOTE_ID).data.strokes);
	});

	it("Replace asked again after a save it could not place puts the ink back", async () => {
		const { d } = disk("none");
		const empty = notePage([]), text = serializePage(empty);
		d.externalWrite(LIVE, text);
		d.externalWrite(NOTE, "Original note\n");
		const source = d.files.get(COPY)!;
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		await inlineInk.ensureLoaded(NOTE);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host);
		const end = host.endGestures.bind(host);
		let ends = 0;
		host.endGestures = async id => {
			await end(id);
			if (++ends !== 2) return;
			await inlineInk.host!.scheduleSidecarNow!(id, structuredClone(empty));
			expect(d.files.get(LIVE)).toBe(text);
		};
		expect(await replaceRow(row, host)).toEqual({ replaced: false, reason: REPLACE_WORDS.noteHasInk });
		expect(ends).toBe(2);
		expect(d.files.get(LIVE)).toBe(text);
		expect(d.files.get(COPY)).toBe(source);
		expect(inlineInk.strokes(NOTE)).toEqual([]);
		const again = await replaceRow(await sourceRow(d, host), host);
		await finishDrawing(inlineInk, store);
		expect(again).toMatchObject({ replaced: true, pageId: NOTE_ID });
		expect(ends).toBe(4);
		const wanted = parsePage(source, NOTE_ID).data.strokes;
		expect(inlineInk.strokes(NOTE)).toEqual(wanted);
		expect(parsePage(d.files.get(LIVE)!, NOTE_ID).data.strokes).toEqual(wanted);
		expect((await reopenNote(replica(d))).ink.strokes(NOTE)).toEqual(wanted);
		expect([...d.files].filter(([p, v]) => p.endsWith("-restore.json") && v === text)).toHaveLength(2);
	});

	it.each(["allocation", "aside rename", "unchanged", "owner", "generation", "staged bytes", "peer temp", "substituted temp", "malformed temp", "successful rename"])(
		"interrupted note inspection at %s", async phase => {
			const { d } = disk("none");
			d.refuseRenameOntoFile = true;
			d.externalWrite(LIVE, serializePage(notePage([])));
			d.externalWrite(NOTE, "Original note\n");
			const source = d.files.get(COPY);
			const store = new PageStore({ vault: { adapter: d } });
			attach(inlineInk, store);
			await inlineInk.ensureLoaded(NOTE);
			const host = replaceHost(d, store);
			const row = await sourceRow(d, host);
			const carrier = store.carrierFor(LIVE), temp = store.tmpFor(LIVE);
			const one = serializePage(notePage(["A"])), two = serializePage(notePage(["B"]));
			const peer = serializePage(notePage(["peer"]));
			const wrap = (text: string) => JSON.stringify({ flushBase: null, page: JSON.parse(text) });
			const scratch = phase === "substituted temp" || phase === "malformed temp";
			const collision = ["allocation", "aside rename", "unchanged", "owner", "generation"].includes(phase);
			const before = store.fileMark(NOTE_ID), prior = inlineInk.record(NOTE);
			let inspecting = false, changed = false, staged = false, reads = 0;
			const events: unknown[] = [];
			const load = store.load.bind(store);
			vi.spyOn(store, "load").mockImplementationOnce(async (id, options) => {
				d.files.delete(LIVE);
				d.externalWrite(scratch ? temp : carrier, scratch ? one : wrap(one));
				inspecting = true;
				try { return await load(id, options); }
				finally { inspecting = false; }
			});
			const read = d.read.bind(d), stat = d.stat.bind(d), exists = d.exists.bind(d);
			const rename = d.rename.bind(d), write = d.write.bind(d), remove = d.remove.bind(d);
			const substitute = () => {
				changed = true;
				events.push(["changed", phase, store.fileMark(NOTE_ID)]);
				if (phase === "owner") host.pathForNote = () => "Peer.md";
				else if (phase === "generation") store.scheduled.set(NOTE_ID, (store.scheduled.get(NOTE_ID) ?? 0) + 1);
				else if (phase === "staged bytes" || phase === "peer temp" || scratch) d.externalWrite(temp, phase === "malformed temp" ? "{" : two);
				else if (phase !== "unchanged") d.externalWrite(carrier, wrap(two));
			};
			vi.spyOn(d, "read").mockImplementation(async p => {
				const v = await read(p);
				if (inspecting) {
					if (p === (scratch ? temp : carrier)) reads++;
					events.push(["read", p, reads, v]);
				}
				return v;
			});
			vi.spyOn(d, "write").mockImplementation(async (p, text) => {
				if (inspecting) {
					events.push(["write", p, text]);
					if (p === temp) staged = true;
				}
				return write(p, text);
			});
			vi.spyOn(d, "stat").mockImplementation(async p => {
				const st = await stat(p);
				if (inspecting) {
					events.push(["stat", p, st]);
					if (p === LIVE && !changed && ((phase === "peer temp" && reads >= 4 && !staged) ||
						(phase === "staged bytes" && staged) || (scratch && reads >= 3))) substitute();
				}
				return st;
			});
			vi.spyOn(d, "exists").mockImplementation(async p => {
				const found = await exists(p);
				if (inspecting) {
					events.push(["exists", p, found]);
					if (p.includes(".flush-conflict-") && !changed && phase !== "aside rename") substitute();
				}
				return found;
			});
			vi.spyOn(d, "rename").mockImplementation(async (p, q) => {
				if (inspecting) {
					events.push(["rename", p, q]);
					if (p === temp && q === LIVE && collision) d.externalWrite(LIVE, peer);
					if (q.includes(".flush-conflict-") && phase === "aside rename") substitute();
				}
				await rename(p, q);
				if (inspecting && phase === "successful rename" && q === LIVE) substitute();
			});
			vi.spyOn(d, "remove").mockImplementation(async p => {
				if (inspecting) events.push(["remove", p]);
				return remove(p);
			});
			const result = await replaceRow(row, host);
			const refused = replica(d), mark = store.fileMark(NOTE_ID);
			expect(inlineInk.record(NOTE)).toBe(prior);
			inlineInk.commit(NOTE, noteStroke("pen", 90));
			await finishDrawing(inlineInk, store);
			const after = replica(d);
			const fresh = replica(refused), opened = await reopenNote(fresh);
			const again = replica(after), drawn = await reopenNote(again);
			const holds = (copy: ListingAdapter, text: string) => [...copy.files.values()].some(value => value === text || value === wrap(text));
			const listed = await offeredCopies(replica(refused));
			console.info("INTERRUPTED", JSON.stringify({ phase, events, result, before, mark, listed,
				refused: [...refused.files], after: [...after.files], cold: [...fresh.files], afterCold: [...again.files],
				opened: opened.ink.strokes(NOTE), next: drawn.ink.strokes(NOTE) }));
			expect(changed).toBe(true);
			expect(result.replaced).toBe(false);
			expect(refused.files.get(COPY)).toBe(source);
			const find = await findInkOffPage(replica(refused), [F], host.lookups);
			expect.soft(find.rows.map(r => r.path)).toContain(COPY);
			if (collision) expect.soft(listed.some(p => refused.files.get(p) === one)).toBe(true);
			else if (refused.files.has(LIVE) && phase !== "malformed temp") expect.soft(listed).toContain(COPY);
			if (phase !== "generation") expect(mark).toBe(before);
			if (collision) {
				expect.soft(refused.files.get(LIVE)).toBe(peer);
				expect.soft(holds(refused, one)).toBe(true);
				expect.soft(holds(after, peer)).toBe(true);
				expect.soft(holds(after, one)).toBe(true);
			}
			if (phase === "allocation" || phase === "aside rename" || phase === "successful rename") {
				expect.soft(refused.files.get(carrier)).toBe(wrap(two));
				expect.soft(holds(after, two)).toBe(true);
			}
			if (phase === "owner" || phase === "generation") expect.soft(refused.files.get(carrier)).toBe(wrap(one));
			if (!collision && phase !== "successful rename") {
				expect.soft(refused.files.has(LIVE)).toBe(false);
				expect.soft(refused.files.get(temp)).toBe(phase === "malformed temp" ? "{" : two);
				if (!scratch) expect.soft(refused.files.get(carrier)).toBe(wrap(one));
				if (phase !== "malformed temp") expect.soft(holds(after, two)).toBe(true);
			}
			if (phase !== "unchanged") expect.soft(events).not.toContainEqual(["remove", carrier]);
			expect.soft(drawn.ink.strokes(NOTE).map(stroke => stroke.id)).toContain("pen");
		});

	for (const folder of [F, "handwriting"]) for (const collision of [false, true]) {
		it.each(["destination", "carrier", "owner", "unchanged", "carrier after sample"])(
			"last pending read in " + folder + (collision ? " at conflict" : " at live") + " changes %s", async phase => {
				const { d } = disk("none");
				d.refuseRenameOntoFile = true;
				const live = folder + "/p1.json", copy = folder + "/p1.conflict-1701.json";
				const source = d.files.get(COPY)!;
				d.files.clear();
				d.dirs.add(folder);
				d.externalWrite(live, serializePage(notePage([])));
				d.externalWrite(copy, source);
				d.externalWrite(NOTE, "Original note\n");
				const use = (adapter: ListingAdapter, ink: InlineInkStore) => {
					const store = new PageStore({ vault: { adapter } });
					store.useInkFolder(folder);
					attach(ink, store);
					return store;
				};
				const store = use(d, inlineInk);
				await inlineInk.ensureLoaded(NOTE);
				const host = replaceHost(d, store);
				const row = (await findInkOffPage(d, [folder], host.lookups)).rows.find(r => r.path === copy)!;
				expect(row.canPutBack).toBe(true);
				const carrier = store.carrierFor(live), temp = store.tmpFor(live);
				const a = serializePage(notePage(["A"])), b = serializePage(notePage(["B"])), peer = serializePage(notePage(["peer"]));
				const wrap = (s: string) => JSON.stringify({ flushBase: null, page: JSON.parse(s) });
				const events: unknown[] = [];
				let active = false, destination = "", sampled = false, hit = false;
				let triggers = 0;
				const load = store.load.bind(store);
				vi.spyOn(store, "load").mockImplementationOnce(async (id, options) => {
					d.files.delete(live);
					d.externalWrite(carrier, wrap(a));
					active = true;
					try { return await load(id, options); }
					finally { active = false; }
				});
				const read = d.read.bind(d), rename = d.rename.bind(d), remove = d.remove.bind(d);
				vi.spyOn(d, "rename").mockImplementation(async (p, q) => {
					if (active && collision && p === temp && q === live) d.externalWrite(live, peer);
					await rename(p, q);
					if (active && p === temp) {
						destination = q;
						events.push(["promoted", q, d.files.get(q)]);
					}
				});
				vi.spyOn(d, "read").mockImplementation(async p => {
					const v = await read(p);
					if (active && destination) {
						events.push(["sample", p, v]);
						if (p === destination && v === a) {
							sampled = true;
							if (phase === "carrier" && !hit) {
								triggers++;
								d.externalWrite(carrier, wrap(b));
								hit = true;
							}
						}
						if (sampled && p === carrier && v === wrap(a) && !hit) {
							triggers++;
							if (phase === "destination") d.externalWrite(destination, b);
							if (phase === "owner") host.pathForNote = () => "Other.md";
							if (phase === "carrier after sample") d.externalWrite(carrier, wrap(b));
							hit = true;
						}
						events.push(["return", p, v, d.files.get(destination), d.files.get(carrier)]);
					}
					return v;
				});
				vi.spyOn(d, "remove").mockImplementation(async p => {
					if (active) events.push(["remove", p, d.files.get(p)]);
					return remove(p);
				});
				const result = await replaceRow(row, host);
				const refused = replica(d);
				const repeat = replica(refused);
				const inspect = use(repeat, new InlineInkStore());
				const occupied = vi.fn();
				const repeatedRemove = vi.spyOn(repeat, "remove");
				await expect(inspect.load(NOTE_ID, { restore: false, inspectReplace: occupied })).rejects.toThrow("occupied");
				expect(occupied).toHaveBeenCalledWith(true);
				expect(repeatedRemove).not.toHaveBeenCalled();
				expect([...repeat.files]).toEqual([...refused.files]);
				const fresh = replica(repeat);
				const cleanup = vi.spyOn(fresh, "remove");
				const open = async (adapter: ListingAdapter) => {
					const ink = new InlineInkStore();
					use(adapter, ink);
					await ink.ensureLoaded(NOTE);
					return ink.strokes(NOTE);
				};
				const cold = await open(fresh);
				const second = replica(fresh);
				const secondRemove = vi.spyOn(second, "remove");
				const twice = await open(second);
				inlineInk.commit(NOTE, noteStroke("pen", 90));
				await finishDrawing(inlineInk, store);
				const after = replica(d), again = replica(after);
				const next = await open(again);
				const last = replica(again);
				const nextRemove = vi.spyOn(last, "remove");
				const nextAgain = await open(last);
				console.info("FINAL_READ", JSON.stringify({ folder, collision, phase, hit, destination, events, result,
					refused: [...refused.files], repeat: [...repeat.files], fresh: [...fresh.files], second: [...second.files],
					after: [...after.files], again: [...again.files], last: [...last.files], cold, twice, next, nextAgain,
					triggers, cleanup: cleanup.mock.calls, secondRemove: secondRemove.mock.calls, nextRemove: nextRemove.mock.calls }));
				expect(hit).toBe(true);
				expect(triggers).toBe(1);
				expect.soft(events).not.toContainEqual(["remove", carrier, expect.anything()]);
				expect.soft(cleanup.mock.calls).toEqual([[carrier]]);
				expect(secondRemove).not.toHaveBeenCalled();
				expect(nextRemove).not.toHaveBeenCalled();
				expect([...second.files]).toEqual([...fresh.files]);
				expect([...last.files]).toEqual([...again.files]);
				expect(cold).toEqual(parsePage(refused.files.get(live)!, NOTE_ID).data.strokes);
				expect(twice).toEqual(cold);
				expect(next.map(s => s.id)).toEqual(["pen"]);
				expect(nextAgain).toEqual(next);
				if (phase === "unchanged" || phase === "owner") {
					expect(fresh.files.get(destination)).toBe(a);
					expect([...fresh.files]).toEqual([...refused.files].filter(([p]) => p !== carrier));
				}
				expect(result.replaced).toBe(false);
				expect(destination.includes(".flush-conflict-")).toBe(collision);
				expect(idsIn(again, live)).toContain("pen");
				expect(next.map(s => s.id)).toContain("pen");
				const changed = phase === "destination" || phase.startsWith("carrier");
				const spares = [folder + "/p1.conflict-1007.json", folder + "/p1.flush-conflict-1006.json"];
				for (const state of [refused, repeat, fresh, second, after, again, last]) {
					expect(state.files.get(copy)).toBe(source);
					if (state === fresh || state === second || state === again || state === last) {
						expect.soft(state.files.has(carrier)).toBe(false);
						const row = (await findInkOffPage(replica(state), [folder], host.lookups)).rows.find(r => r.path === copy);
						expect.soft(row?.canPutBack).toBe(true);
					}
					const twoSpares = !collision && (phase === "unchanged" || phase === "owner") && (state === again || state === last);
					for (const text of [source, a, ...(collision ? [peer] : []), ...(changed ? [b] : [])]) {
						expect.soft([...state.files.values()].some(s => s === text || s === wrap(text)), "missing " + text).toBe(true);
						if (twoSpares && text === a) {
							expect.soft(spares.map(p => state.files.get(p)), "both spare copies hold the whole older drawing").toEqual([a, a]);
							expect.soft([...state.files.values()].filter(s => s === text), "a third copy or one missing " + text).toHaveLength(2);
						} else if (state === fresh || state === second || state === again || state === last)
							expect.soft([...state.files.values()].filter(s => s === text), "duplicate or absent " + text).toHaveLength(1);
					}
				}
				expect.soft(refused.files.get(carrier)).toBe(wrap(phase.startsWith("carrier") ? b : a));
			});
	}

	function pendingStore(d: ListingAdapter, folder: string) {
		const store = new PageStore({ vault: { adapter: d } });
		store.useInkFolder(folder);
		return store;
	}

	async function openPending(d: ListingAdapter, folder: string) {
		const store = pendingStore(d, folder), ink = new InlineInkStore();
		attach(ink, store);
		await ink.ensureLoaded(NOTE);
		await ink.record(NOTE).loadInFlight;
		return { d, store, ink };
	}

	async function choosePending(d: ListingAdapter, folder: string, current: string, old: string) {
		const { store, ink } = await openPending(d, folder);
		const live = folder + "/p1.json";
		const host = forkHost(d, store, ink);
		resetForks();
		await refreshForks(host, folder);
		const offer = listForks().find(r => r.incomingPath.includes(".flush-conflict-") && d.files.get(r.incomingPath) === old);
		expect(offer).toBeDefined();
		const rows = (await findInkOffPage(d, [folder], lookups({ [NOTE_ID]: [NOTE] }))).rows;
		expect(rows.find(r => r.path === offer!.incomingPath)?.canPutBack).toBe(true);
		expect(d.files.get(live)).toBe(current);
		const result = await applyForkDecision(host, offer!, "take-theirs");
		await finishDrawing(ink, store);
		expect(result).toMatchObject({ kind: "applied", wrote: true });
		expect(d.files.get(live)).toBe(old);
		expect([...d.files].some(([p, v]) => p.endsWith("-restore.json") && v === current)).toBe(true);
		const cold = await openPending(replica(d), folder);
		expect(cold.ink.strokes(NOTE)).toEqual(parsePage(old, NOTE_ID).data.strokes);
		resetForks();
	}

	for (const folder of [F, "handwriting"]) {
		it.each(["moved", "empty", "absent"])("first interrupted note in " + folder + " with %s live", async state => {
			const d = disk("none").d;
			d.files.clear();
			d.dirs.add(folder);
			const live = folder + "/p1.json", carrier = live + ".flush";
			const old = serializePage(notePage(["A"]));
			const now = state === "absent" ? null : serializePage({ ...notePage([]), strokes: state === "empty" ? [] : [noteStroke("A", 45)] });
			d.externalWrite(carrier, JSON.stringify({ flushBase: null, page: JSON.parse(old) }));
			if (now !== null) d.externalWrite(live, now);
			const before = [...d.files];
			const first = await openPending(d, folder);
			const second = await openPending(replica(d), folder);
			console.info("FIRST_PENDING", JSON.stringify({ folder, state, before, first: [...d.files], second: [...second.d.files] }));
			for (const env of [first, second]) {
				expect.soft(env.d.files.get(live)).toBe(now ?? old);
				expect.soft(env.ink.strokes(NOTE)).toEqual(parsePage(now ?? old, NOTE_ID).data.strokes);
				expect([...env.d.files.values()]).toContain(old);
			}
			if (now !== null) await choosePending(replica(d), folder, now, old);
			else expect([...d.files.keys()]).toEqual([live]);
		});

		for (const prior of [false, true]) for (const modern of [false, true]) {
			it.each(["empty", "moved", "absent"])("recycle pending note in " + folder + " prior " + prior + " modern " + modern + " live %s", async state => {
				const d = disk("none").d;
				d.files.clear();
				d.dirs.add(folder);
				const live = folder + "/p1.json", carrier = live + ".flush", trash = folder + "/trash";
				const earlier = serializePage(notePage(["earlier"])), priorPath = trash + "/p1-1100.json";
				if (prior) {
					d.dirs.add(trash);
					d.externalWrite(priorPath, earlier);
				}
				const old = serializePage(notePage(["A"]));
				const now = state === "absent" ? null : serializePage({ ...notePage([]), strokes: state === "empty" ? [] : [noteStroke("A", 45)] });
				d.externalWrite(carrier, JSON.stringify({ flushBase: null, ...(modern ? { flushInFlight: [] } : {}), page: JSON.parse(old) }));
				if (now !== null) d.externalWrite(live, now);
				const before = [...d.files];
				expect(await pendingStore(d, folder).remove(NOTE_ID)).toBe(true);
				const deleted = [...d.files];
				const first = await openPending(d, folder);
				const second = await openPending(replica(d), folder);
				console.info("DELETE_PENDING", JSON.stringify({ folder, prior, modern, state, before, deleted, first: [...d.files], second: [...second.d.files],
					drawn: first.ink.strokes(NOTE), cold: second.ink.strokes(NOTE) }));
				expect(deleted.some(([p]) => p === live || p === carrier)).toBe(false);
				expect(deleted.some(([, v]) => v === old)).toBe(true);
				if (prior) expect(deleted).toContainEqual([priorPath, earlier]);
				for (const env of [first, second]) {
					expect.soft(env.ink.strokes(NOTE)).toEqual(parsePage(now ?? old, NOTE_ID).data.strokes);
					expect.soft([...env.d.files.values()]).toContain(old);
					expect.soft(env.d.files.get(live)).toBe(state === "empty" && !prior ? undefined : now ?? old);
					if (prior) expect.soft(env.d.files.get(priorPath)).toBe(earlier);
				}
				if (now !== null) {
					const saved = deleted.find(([p, v]) => p.endsWith("-flush.json") && v === old);
					expect.soft(saved).toBeDefined();
					if (saved) {
						const copy = replica(d);
						const rows = (await findInkOffPage(copy, [folder], lookups({ [NOTE_ID]: [NOTE] }))).rows;
						const row = rows.find(r => r.path === saved[0])!;
						expect(row.canPutBack).toBe(true);
						const store = pendingStore(copy, folder);
						const host: ReplaceHost = {
							adapter: copy, store, lookups: lookups({ [NOTE_ID]: [NOTE] }),
							pathForNote: () => NOTE, openNote: () => null, openPdf: () => null,
							confirm: async () => true, endGestures: async () => {},
						};
						const intact = new Map(copy.files);
						const result = await replaceRow(row, host);
						if (state === "moved") {
							expect(result).toEqual({ replaced: false, reason: REPLACE_WORDS.noteHasInk });
							expect(copy.files).toEqual(intact);
							const recovery = await recoveryFixture(copy, store, host, () => {});
							expect((await recoverRow(row, recovery)).recovered).toBe(true);
							const again = await openPending(replica(copy), folder);
							expect(again.d.files.get(live)).toBe(now);
							expect(again.d.files.get(saved[0])).toBe(old);
							expect(again.d.files.get(folder + "/fresh.json")).toBe(serializePage({ ...notePage(["A"]), pageId: "fresh" }));
							if (prior) expect(again.d.files.get(priorPath)).toBe(earlier);
							return;
						}
						expect(result.replaced).toBe(true);
						const returned = await openPending(replica(copy), folder);
						expect(returned.d.files.get(live)).toBe(old);
						expect(returned.ink.strokes(NOTE)).toEqual(parsePage(old, NOTE_ID).data.strokes);
						if (prior) expect([...returned.d.files.values()]).toContain(earlier);
					}
				}
			});
		}
	}

	for (const folder of [F, "handwriting"]) for (const modern of [false, true]) {
		const other = folder === F ? "handwriting" : F;
		const places: Array<[string, string]> = [
			["the other folder's trash", other + "/trash/p1-1100.json"],
			["a copy another device left in its own trash", folder + "/trash/p1-1100-external.json"],
			["a second copy of the same moment", folder + "/trash/p1-1100-2.json"],
		];
		it.each(places)("a deleted empty note in " + folder + " explicit list " + modern + " comes back empty beside older ink in %s", async (_where, earlierAt) => {
			const d = disk("none").d;
			d.files.clear();
			d.dirs.add(folder);
			const live = folder + "/p1.json", carrier = live + ".flush";
			const empty = serializePage(notePage([])), earlier = serializePage(notePage(["earlier"])), old = serializePage(notePage(["A"]));
			d.dirs.add(earlierAt.slice(0, earlierAt.lastIndexOf("/")));
			d.externalWrite(earlierAt, earlier);
			d.externalWrite(live, empty);
			d.externalWrite(carrier, JSON.stringify({ flushBase: null, ...(modern ? { flushInFlight: [] } : {}), page: JSON.parse(old) }));
			expect(await pendingStore(d, folder).remove(NOTE_ID)).toBe(true);
			const deleted = [...d.files];
			expect(deleted.some(([p]) => p === live || p === carrier)).toBe(false);
			expect(deleted).toContainEqual([earlierAt, earlier]);
			expect(deleted.filter(([p, v]) => p.startsWith(folder + "/trash/") && p.endsWith("-flush.json") && v === old)).toHaveLength(1);
			const first = await openPending(d, folder);
			const second = await openPending(replica(d), folder);
			for (const env of [first, second]) {
				expect.soft(env.ink.strokes(NOTE)).toEqual([]);
				expect.soft(env.d.files.get(live)).toBe(empty);
				expect.soft(env.d.files.has(other + "/p1.json")).toBe(false);
				expect.soft(env.d.files.get(earlierAt)).toBe(earlier);
				expect.soft([...env.d.files.values()].filter(v => v === old)).toHaveLength(1);
			}
			second.ink.commit(NOTE, noteStroke("next", 80));
			await finishDrawing(second.ink, second.store);
			expect(idsIn(second.d, live)).toEqual(["next"]);
			expect(second.d.files.get(earlierAt)).toBe(earlier);
		});

		it("a deleted empty note in " + folder + " explicit list " + modern + " keeps its place when a trash cannot be listed", async () => {
			const d = disk("none").d;
			d.files.clear();
			d.dirs.add(folder);
			const live = folder + "/p1.json", earlierAt = other + "/trash/p1-1100.json";
			const empty = serializePage(notePage([])), earlier = serializePage(notePage(["earlier"])), old = serializePage(notePage(["A"]));
			d.dirs.add(other + "/trash");
			d.externalWrite(earlierAt, earlier);
			d.externalWrite(live, empty);
			d.externalWrite(live + ".flush", JSON.stringify({ flushBase: null, ...(modern ? { flushInFlight: [] } : {}), page: JSON.parse(old) }));
			const list = d.list.bind(d);
			let failing = true;
			vi.spyOn(d, "list").mockImplementation(async dir => {
				if (failing && dir === other + "/trash") throw Object.assign(new Error("EBUSY " + dir), { code: "EBUSY" });
				return list(dir);
			});
			expect(await pendingStore(d, folder).remove(NOTE_ID)).toBe(true);
			failing = false;
			const kept = [...d.files].filter(([p, v]) => /\/trash\/p1-\d+(-\d+)?\.json$/.test(p) && v === empty);
			expect.soft(kept.map(([p]) => p.startsWith(folder + "/trash/"))).toEqual([true]);
			const opened = await openPending(d, folder);
			expect.soft(opened.ink.strokes(NOTE)).toEqual([]);
			expect.soft(d.files.get(live)).toBe(empty);
			expect(d.files.get(earlierAt)).toBe(earlier);
			expect([...d.files.values()]).toContain(old);
		});

		it.each(["no trash", "unfinished and set-aside names only", "another page's generation"])(
			"a deleted empty note in " + folder + " explicit list " + modern + " leaves no empty copy with %s", async arm => {
				const d = disk("none").d;
				d.files.clear();
				d.dirs.add(folder);
				const live = folder + "/p1.json";
				const empty = serializePage(notePage([])), earlier = serializePage(notePage(["earlier"])), old = serializePage(notePage(["A"]));
				const beside: string[] = [];
				if (arm === "unfinished and set-aside names only") {
					for (const home of [folder, other]) for (const tag of ["flush", "tmp", "superseded", "wipe", "restore"]) beside.push(home + "/trash/p1-1100-" + tag + ".json");
				}
				if (arm === "another page's generation") beside.push(folder + "/trash/p10-1100.json", other + "/trash/q-p1-1100.json");
				for (const path of beside) {
					d.dirs.add(path.slice(0, path.lastIndexOf("/")));
					d.externalWrite(path, earlier);
				}
				d.externalWrite(live, empty);
				d.externalWrite(live + ".flush", JSON.stringify({ flushBase: null, ...(modern ? { flushInFlight: [] } : {}), page: JSON.parse(old) }));
				expect(await pendingStore(d, folder).remove(NOTE_ID)).toBe(true);
				expect([...d.files.values()]).not.toContain(empty);
				for (const path of beside) expect(d.files.get(path)).toBe(earlier);
				const opened = await openPending(d, folder);
				expect(opened.ink.strokes(NOTE)).toEqual([]);
				expect(d.files.has(live)).toBe(false);
				expect([...d.files.values()]).toContain(old);
				for (const path of beside) expect(d.files.get(path)).toBe(earlier);
			});
	}

	for (const folder of [F, "handwriting"]) for (const ownerChange of [false, true]) {
		for (const modern of [false, true]) it.each(["erase", "move"])(
			"older pending ink in " + folder + " owner change " + ownerChange + " explicit list " + modern + " followed by %s", async operation => {
				const d = disk("none").d;
				d.refuseRenameOntoFile = true;
				d.files.clear();
				d.dirs.add(folder);
				const live = folder + "/p1.json", carrier = live + ".flush", copy = folder + "/p1.conflict-1701.json";
				const a = serializePage(notePage(["A"])), original = serializePage(notePage(["k1"]));
				const pending = JSON.stringify({ flushBase: null, page: JSON.parse(a) });
				d.externalWrite(live, serializePage(notePage([])));
				d.externalWrite(copy, original);
				d.externalWrite(NOTE, "Original note\n");
				const store = pendingStore(d, folder);
				attach(inlineInk, store);
				await inlineInk.ensureLoaded(NOTE);
				const host = replaceHost(d, store);
				const row = (await findInkOffPage(d, [folder], host.lookups)).rows.find(r => r.path === copy)!;
				const load = store.load.bind(store), read = d.read.bind(d);
				let active = false, promoted = false, lastRead = 0;
				vi.spyOn(store, "load").mockImplementationOnce(async (id, options) => {
					d.files.delete(live);
					d.externalWrite(carrier, pending);
					active = true;
					try { return await load(id, options); }
					finally { active = false; }
				});
				vi.spyOn(d, "read").mockImplementation(async p => {
					const value = await read(p);
					if (active && p === live && value === a) promoted = true;
					if (active && promoted && p === carrier && value === pending) {
						lastRead++;
						if (ownerChange) host.pathForNote = () => "Other.md";
					}
					return value;
				});
				expect((await replaceRow(row, host)).replaced).toBe(false);
				expect(lastRead).toBe(1);
				expect(d.files.get(live)).toBe(a);
				expect(d.files.get(carrier)).toBe(pending);
				inlineInk.commit(NOTE, noteStroke("pen", 90));
				await finishDrawing(inlineInk, store);
				const firstPen = [...d.files];
				expect(idsIn(d, live)).toEqual(["pen"]);
				expect(d.files.get(folder + "/p1.conflict-1007.json")).toBe(a);
				expect(d.files.get(carrier)).toBe(pending);
				if (modern) d.files.set(carrier, JSON.stringify({ flushBase: null, flushInFlight: [], page: JSON.parse(a) }));
				if (operation === "erase") {
					expect(inlineInk.takeLive(NOTE, ["pen"]).map(r => r.stroke.id)).toEqual(["pen"]);
					inlineInk.save(NOTE);
					await finishDrawing(inlineInk, store);
				} else {
					const peer = disk("none").d;
					peer.files.clear();
					peer.dirs.add(folder);
					peer.externalWrite(live, a);
					const moved = await openPending(peer, folder);
					moved.ink.moveStrokes(NOTE, ["A"], 35, 7);
					moved.ink.save(NOTE);
					await finishDrawing(moved.ink, moved.store);
					d.externalWrite(live, peer.files.get(live)!);
				}
				const current = d.files.get(live)!, before = [...d.files];
				const expected = parsePage(current, NOTE_ID).data.strokes;
				if (operation === "erase") expect(expected).toEqual([]);
				else expect(expected).toMatchObject([{ id: "A", points: [{ x: 45, y: 17 }, { x: 55, y: 27 }] }]);
				const once = await openPending(replica(d), folder);
				const twice = await openPending(replica(once.d), folder);
				const second = [...twice.d.files];
				console.info("PENDING_LIVE", JSON.stringify({ folder, ownerChange, modern, operation, firstPen, before, current,
					first: [...once.d.files], second, opened: once.ink.strokes(NOTE), reopened: twice.ink.strokes(NOTE) }));
				for (const entry of [once, twice]) {
					expect.soft(entry.d.files.get(live)).toBe(current);
					expect.soft(entry.ink.strokes(NOTE)).toEqual(expected);
					expect(entry.d.files.get(copy)).toBe(original);
					expect([...entry.d.files.values()]).toContain(a);
					expect([...entry.d.files.values()]).toContain(current);
				}
				await choosePending(replica(twice.d), folder, current, a);
				const next = noteStroke("next", 120);
				next.bbox = { x: 116, y: 6, width: 18, height: 18 };
				twice.ink.commit(NOTE, next);
				await finishDrawing(twice.ink, twice.store);
				const cold = await openPending(replica(twice.d), folder);
				expect(cold.d.files.get(live)).toBe(serializePage({ ...notePage([]), strokes: [...expected, next] }));
				expect(cold.ink.strokes(NOTE)).toEqual([...expected, next]);
				expect([...cold.d.files.values()]).toContain(a);
				expect(cold.d.files.get(copy)).toBe(original);
			});
	}

	it("distinguishes missing pending metadata from a known precursor and other surfaces", async () => {
		const { carrierSucceeds } = await import("../persistence/PageStoreLoad");
		const { contentStamp } = await import("../persistence/PageStore");
		const store = pendingStore(disk("none").d, F);
		const current = serializePage(notePage([])), stamp = contentStamp(current);
		const base = { flushBase: null, page: notePage(["A"]) };
		function decision(extra: Record<string, unknown>, live: string | null = current) {
			const c = store.parseCarrier(JSON.stringify({ ...base, ...extra }), NOTE_ID);
			return c && carrierSucceeds(c, live, NOTE_ID);
		}
		expect(decision({})).toBe(false);
		expect(decision({}, null)).toBe(true);
		expect(decision({ flushInFlight: [] })).toBe(false);
		expect(decision({ flushInFlight: ["other"] })).toBe(false);
		expect(decision({ flushInFlight: [null] })).toBe(true);
		expect(decision({ flushInFlight: null })).toBe(true);
		expect(decision({ flushInFlight: [42] })).toBe(true);
		expect(decision({ flushBase: "other" })).toBe(true);
		expect(decision({ flushBase: stamp, flushInFlight: [] })).toBe(true);
		expect(decision({ flushInFlight: [stamp] })).toBe(true);
		expect(decision({ page: { ...base.page, pageId: "different" } })).toBeNull();
		expect(decision({ page: { ...base.page, surface: "pdf" } })).toBe(true);
		expect(decision({}, JSON.stringify({ ...notePage([]), surface: "pdf" }))).toBe(true);
		expect(decision({}, JSON.stringify({ ...notePage([]), pageId: "other" }))).toBe(true);
		expect(decision({}, JSON.stringify({ ...notePage([]), pageId: undefined }))).toBe(true);
		expect(decision({ flushBase: 7 })).toBeNull();
		expect(decision({ page: { ...base.page, schemaVersion: 999 } })).toBeNull();
		expect(decision({}, "{")).toBe(false);
	});

	async function offeredCopies(d: ListingAdapter) {
		const { ForkResolutionModal } = await import("../persistence/ForkResolutionModal");
		const host = forkHost(d, new PageStore({ vault: { adapter: d } }), new InlineInkStore());
		resetForks();
		await refreshForks(host, F);
		const element = {
			empty: vi.fn(), createDiv() { return this; }, createEl() { return this; }, addEventListener: vi.fn(),
		};
		const modal = Object.create(ForkResolutionModal.prototype) as InstanceType<typeof ForkResolutionModal>;
		Object.assign(modal, { host, contentEl: element });
		const wire = vi.spyOn(modal as unknown as {
			wire(all: HTMLElement[], button: HTMLElement, rec: { incomingPath: string }, decision: string): void;
		}, "wire");
		await modal.onOpen();
		return wire.mock.calls.filter(([, , , decision]) => decision === "take-theirs").map(([, , rec]) => rec.incomingPath);
	}

	for (const open of [true, false]) {
		const route = open ? "open" : "closed";
		const steps = ["first gesture", "safety copy", "last gesture", "new owner", "read failure", "clean", "save in progress"];
		if (!open) steps.push("open declined", "owner at fallback", "fallback read failure");
		it.each(steps)("Replace in the " + route + " note checks the served picture destination at %s", async step => {
			const { d } = disk("none");
			const empty = serializePage(notePage([]));
			const arriving = serializePage(notePage(["synced"]));
			d.externalWrite(LIVE, empty);
			d.externalWrite(NOTE, "Original note\n");
			const original = pictureCopy(d), source = d.files.get(original);
			const store = new PageStore({ vault: { adapter: d } });
			attach(inlineInk, store);
			const host = replaceHost(d, store);
			const row = await sourceRow(d, host, original);
			if (open) await inlineInk.ensureLoaded(NOTE);
			const served = await store.resolvePath(NOTE_ID);
			expect(served).toBe(LIVE);
			const mark = store.fileMark(NOTE_ID);
			const arrive = () => {
				const before = store.fileMark(NOTE_ID);
				d.externalWrite(served, arriving);
				expect(store.fileMark(NOTE_ID)).toBe(before);
			};
			let safety: string | null = null, ended = 0, owner = NOTE;
			let declined = false, handed = false, saves = 0, failed = false;
			host.pathForNote = () => owner;
			const end = host.endGestures.bind(host);
			host.endGestures = async id => {
				await end(id);
				ended++;
				if ((ended === 1 && step === "first gesture") || (ended === 2 && step === "last gesture")) arrive();
				if (ended === 2 && step === "new owner") owner = "Other.md";
			};
			const preserve = store.preserve.bind(store);
			vi.spyOn(store, "preserve").mockImplementationOnce(async (id, tag) => {
				safety = await preserve(id, tag);
				expect(safety).toBeTruthy();
				expect(d.files.get(safety!)).toBe(empty);
				if (step === "safety copy") arrive();
				return safety;
			});
			const read = d.read.bind(d);
			vi.spyOn(d, "read").mockImplementation(async path => {
				if (path === served && !failed && ((step === "read failure" && safety) || (step === "fallback read failure" && declined))) {
					failed = true;
					throw new Error("unreadable");
				}
				return read(path);
			});
			const take = host.restoreOpen!.bind(host);
			host.restoreOpen = async (id, data, ask) => {
				handed = !!await take(id, data, ask);
				declined = !handed;
				if (declined && step === "open declined") arrive();
				if (declined && step === "owner at fallback") owner = "Other.md";
				return handed;
			};
			const save = store.saveNow.bind(store);
			vi.spyOn(store, "saveNow").mockImplementation(async (id, data) => {
				saves++;
				if (step === "save in progress") arrive();
				return save(id, data);
			});
			seen.handed.length = 0;
			const result = await replaceRow(row, host);
			const live = d.files.get(served);
			const current = open ? inlineInk.strokes(NOTE).map(s => s.id) : [];
			const listed = (await findInkOffPage(d, [F], host.lookups)).rows.some(r => r.path === original);
			const fresh = await cold(d);
			const reopened = new InlineInkStore();
			attach(reopened, new PageStore({ vault: { adapter: d } }));
			await reopened.ensureLoaded(NOTE);
			const copies = [...d.files].filter(([p]) => p.includes(".conflict-"));
			const exact = copies.filter(([, text]) => text === arriving).map(([p]) => p);
			const offered = await offeredCopies(d);
			const offeredInk = exact.filter(p => offered.includes(p));
			const pictures = [...d.files].filter(([p]) => p.endsWith(".hwi")).map(([p, data]) => [p, bytes(data)]);
			console.info("Picture destination", JSON.stringify({ route, step, ended, handed, declined, saves, failed,
				mark, accepted: result.replaced, live: idsIn(d, served), current, fresh, reopened: reopened.strokes(NOTE).map(s => s.id),
				sourceUnchanged: d.files.get(original) === source, listed, safety, safetyEmpty: !!safety && d.files.get(safety) === empty,
				pictures, conflicts: copies.map(([p]) => p), exact, offered, offeredInk }));
			const late = step === "save in progress";
			const success = late || step === "clean";
			const early = step === "first gesture";
			const synced = early || step === "safety copy" || step === "last gesture" || step === "open declined";
			const fallback = step === "open declined" || step === "owner at fallback" || step === "fallback read failure";
			expect.soft(result.replaced).toBe(success);
			expect.soft(ended).toBe(early ? 1 : 2);
			expect.soft(failed).toBe(step.endsWith("read failure"));
			expect.soft(handed).toBe(open && success);
			expect.soft(declined).toBe(!open && (success || fallback));
			expect.soft(seen.handed).toEqual(success || fallback ? [NOTE_ID] : []);
			expect.soft(saves).toBe(success ? 1 : 0);
			expect.soft(current).toEqual(open && success ? ["k1"] : []);
			expect.soft(listed).toBe(!success);
			expect.soft(d.files.get(NOTE)).toBe("Original note\n");
			expect.soft(d.files.get(COPY)).toBe(serializePage(notePage(["k1"])));
			expect.soft(pictures).toEqual([[F + "/trash/" + NOTE_ID + "+pic.hwi", [8, 9]], ...(early ? [] : [[beside, [8, 9]]])]);
			if (early) expect.soft(safety).toBeNull();
			else {
				expect.soft(safety).toBeTruthy();
				if (safety) {
					expect.soft(d.files.get(safety)).toBe(empty);
					expect.soft(await cold(d, NOTE_ID, safety)).toEqual({ strokes: [], images: [], served: null });
				}
			}
			if (!success) {
				expect.soft(d.files.get(original)).toBe(source);
				expect.soft(live).toBe(synced ? arriving : empty);
			} else expect.soft(d.files.get(original + ".put-back")).toBe(source);
			const want = success ? ["k1"] : synced ? ["synced"] : [];
			expect.soft(fresh).toEqual({ strokes: want, images: success ? [IMG] : [], served: success ? [8, 9] : null });
			const expectedPage = parsePage(success ? source! : synced ? arriving : empty, NOTE_ID).data;
			expect.soft(reopened.strokes(NOTE)).toEqual(expectedPage.strokes);
			expect.soft(reopened.images(NOTE)).toEqual(success ? [IMG] : []);
			expect.soft(copies).toHaveLength(late ? 2 : 1);
			if (late) {
				expect.soft(exact).toHaveLength(1);
				expect.soft(offeredInk).toEqual(exact);
			} else expect.soft(exact).toEqual([]);
		});
	}

	it("Replace leaves fresh ink in the note when it arrives during picture transfer", async () => {
		const { d } = disk("none");
		d.externalWrite(LIVE, serializePage(notePage([])));
		const source = pictureCopy(d);
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host, source);
		const live = serializePage(notePage(["arrived"]));
		const files = d as BinaryDisk;
		const append = files.appendBinary.bind(files);
		const original = files.files.get(source);
		const before = vi.spyOn(store, "preserve");
		const handover = vi.fn(host.restoreOpen);
		host.restoreOpen = handover;
		let writes = 0;
		vi.spyOn(files, "appendBinary").mockImplementationOnce(async (path, data) => {
			await append(path, data);
			d.externalWrite(LIVE, live);
			writes++;
		});
		const result = await replaceRow(row, host);
		expect(writes).toBe(1);
		expect.soft(result.replaced).toBe(false);
		expect.soft(d.files.get(LIVE)).toBe(live);
		expect.soft(d.files.get(source)).toBe(original);
		expect.soft(bytes(d.files.get(F + "/trash/" + NOTE_ID + "+pic.hwi"))).toEqual([8, 9]);
		expect.soft(bytes(d.files.get(beside))).toEqual([8, 9]);
		expect.soft(before).not.toHaveBeenCalled();
		expect.soft(handover).not.toHaveBeenCalled();
		const fresh = new PageStore({ vault: { adapter: d } });
		expect.soft((await fresh.load(NOTE_ID, { restore: false }))?.data.strokes).toEqual(parsePage(live, NOTE_ID).data.strokes);
		expect.soft(await cold(d)).toEqual({ strokes: ["arrived"], images: [], served: null });
	});

	it.each(["clean", "memory", "changed note", "unreadable", "changed mark"])("Replace checks the note again after picture transfer with %s", async phase => {
		const { d } = disk("none");
		const empty = serializePage(notePage([]));
		d.externalWrite(LIVE, empty);
		const source = pictureCopy(d);
		const original = d.files.get(source);
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		const host = replaceHost(d, store);
		const row = await sourceRow(d, host, source);
		const before = vi.spyOn(store, "preserve");
		const handover = vi.fn(host.restoreOpen);
		host.restoreOpen = handover;
		const open = phase === "memory";
		if (open) await inlineInk.ensureLoaded(NOTE);
		let note = NOTE;
		host.pathForNote = () => note;
		const mark = store.fileMark.bind(store);
		let changed = false;
		vi.spyOn(store, "fileMark").mockImplementation(id => mark(id) + (changed ? "-new" : ""));
		let late = 0;
		const read = d.read.bind(d);
		const arriving = noteStroke("new", 71);
		vi.spyOn(d, "read").mockImplementation(async path => {
			const text = await read(path);
			if (path === LIVE && d.files.has(beside) && !late) {
				late++;
				if (phase === "unreadable") throw new Error("read failed");
				if (open) inlineInk.record(NOTE).strokes.push(arriving);
				if (phase === "changed note") note = "Other.md";
				if (phase === "changed mark") changed = true;
			}
			return text;
		});
		const result = await replaceRow(row, host);
		expect(late).toBe(1);
		expect(bytes(d.files.get(F + "/trash/" + NOTE_ID + "+pic.hwi"))).toEqual([8, 9]);
		expect(bytes(d.files.get(beside))).toEqual([8, 9]);
		if (phase === "clean") {
			expect(result.replaced).toBe(true);
			expect(await cold(d)).toEqual({ strokes: ["k1"], images: [IMG], served: [8, 9] });
			return;
		}
		expect(result.replaced).toBe(false);
		expect(before).not.toHaveBeenCalled();
		expect(handover).not.toHaveBeenCalled();
		expect(d.files.get(LIVE)).toBe(empty);
		expect(d.files.get(source)).toBe(original);
		expect(await cold(d)).toEqual({ strokes: [], images: [], served: null });
		if (open) expect(inlineInk.strokes(NOTE)).toEqual([arriving]);
	});

	it("the picture arriving while the adjacent name is checked stays visible in both copies", async () => {
		const { d, files, host, rec } = await kept(fallback, B);
		files.delete(fallback);
		let staged = false, checked = 0, delivered = false;
		const append = d.appendBinary.bind(d);
		vi.spyOn(d, "appendBinary").mockImplementationOnce(async (path, data) => {
			await append(path, data);
			staged = true;
		});
		const exists = d.exists.bind(d);
		vi.spyOn(d, "exists").mockImplementation(async path => {
			const found = await exists(path);
			if (staged && path === beside && ++checked === 2) {
				expect(found).toBe(false);
				files.set(fallback, new Uint8Array(A).buffer);
				delivered = true;
				expect(await cold(d)).toEqual(pictured("L"));
			}
			return found;
		});
		const out = await applyForkDecision(host, rec, "take-theirs");
		expect(delivered).toBe(true);
		expect(out).toMatchObject({ kind: "applied", wrote: true });
		expect(bytes(files.get(fallback))).toEqual(A);
		expect(bytes(files.get(incoming))).toEqual(B);
		const copies = [...files.keys()].filter(path => path.endsWith("-restore.json"));
		expect.soft(bytes(files.get(beside))).not.toEqual(B);
		expect.soft(await cold(d)).toEqual(pictured("K"));
		expect.soft(await Promise.all(copies.map(path => cold(d, NOTE_ID, path)))).toEqual([pictured("L")]);
	});

	it.each(["changed source", "equal bytes", "mixed group"])("kept comparison %s", async arm => {
		const mixed = arm === "mixed group", equal = arm === "equal bytes";
		const ids = mixed ? ["pic", "middle", "last"] : ["pic"];
		const { d, files, store, host, rec } = await kept(fallback, mixed ? B : A, ids);
		const dest = (id: string) => F + "/p1+" + id + ".hwi";
		const src = (id: string) => F + "/old+" + id + ".hwi";
		const body = (id: string) => bytes(files.get(dest(id)));
		const preliminary = bytes(await d.readBinary(incoming));
		if (arm === "changed source") files.set(incoming, new Uint8Array(B).buffer);
		const sources = ids.map(id => bytes(files.get(src(id))));
		const initial = files.get(LIVE);
		const events: unknown[] = [];
		const staged: (number[] | null)[] = [], renamed: string[] = [];
		const originalReads: string[] = [];
		let atPreserve: (number[] | null)[] | undefined;
		const wait = pausePoint();
		const read = d.readBinary.bind(d), append = d.appendBinary.bind(d), move = d.rename.bind(d);
		const preserve = store.preserve.bind(store);
		let peer = false, peerDone = false, peerChecked = 0;
		vi.spyOn(d, "readBinary").mockImplementation(async path => {
			const data = await read(path);
			if (!atPreserve) {
				events.push({ read: path, bytes: bytes(data), peer });
				if (!peer && path.startsWith(F + "/old+")) originalReads.push(path);
			}
			return data;
		});
		vi.spyOn(d, "appendBinary").mockImplementation(async (path, data) => {
			if (!atPreserve) {
				events.push({ append: path, bytes: bytes(data), targets: ids.map(body) });
				staged.push(bytes(data));
				if (mixed && staged.length === 1) await wait.wait();
			}
			return append(path, data);
		});
		vi.spyOn(d, "rename").mockImplementation(async (from, to) => {
			if (!atPreserve && to.endsWith(".hwi")) {
				events.push({ move: to, from, prepared: staged.length });
				renamed.push(to);
			}
			return move(from, to);
		});
		vi.spyOn(store, "preserve").mockImplementationOnce(async (id, tag) => {
			atPreserve = ids.map(body);
			events.push({ preserve: id, tag, targets: atPreserve });
			return preserve(id, tag);
		});
		const taking = applyForkDecision(host, rec, "take-theirs");
		let peerWork: Promise<void> | undefined;
		if (mixed) {
			try {
				expect(await Promise.race([wait.paused, taking])).toBeUndefined();
				const other = host.picturesFor!(rec)!;
				peer = true;
				peerWork = other.carry(serializePage({ ...notePage(["K"]), pageId: "old", images: [{ ...IMG, id: "last" }] }),
					() => { peerChecked++; }).then(() => { peerDone = true; });
				await vi.advanceTimersByTimeAsync(0);
				events.push({ held: true, peerChecked, peerDone, staged: staged.length, names: ids.map(body) });
				expect(peerChecked).toBeGreaterThan(0);
				expect(peerDone).toBe(false);
				expect(staged).toHaveLength(1);
				expect(ids.map(body)).toEqual([null, null, null]);
				expect(renamed).toEqual([]);
			} finally {
				peer = false;
				wait.resume();
			}
		}
		const out = await taking;
		await peerWork;
		const copies = [...files.keys()].filter(path => path.endsWith("-restore.json"));
		const live = await cold(d), safety = await Promise.all(copies.map(path => cold(d, NOTE_ID, path)));
		const originals = ids.map(id => bytes(files.get(src(id))));

		expect(out).toMatchObject({ kind: "applied", wrote: true, stillListed: false });
		expect(preliminary).toEqual(mixed ? B : A);
		expect(sources[0]).toEqual(equal ? A : B);
		expect(originalReads).toEqual(ids.map(src));
		expect(originals).toEqual(sources);
		expect(bytes(files.get(fallback))).toEqual(A);
		expect(peerDone).toBe(mixed);
		expect(copies.map(path => files.get(path))).toEqual([initial]);
		expect(live.strokes).toEqual(["K"]);
		expect(live.images.map(img => img.id)).toEqual(ids);
		if (mixed) expect(atPreserve?.slice(1)).toEqual([[7, 8], [9, 10]]);
		expect.soft(staged).toEqual(equal ? [A] : mixed ? [[7, 8], [9, 10]] : []);
		expect.soft(renamed).toEqual((equal ? ids : ids.slice(1)).map(dest));
		expect.soft(atPreserve?.[0]).toEqual(equal ? A : null);
		expect.soft(live.served).toEqual(A);
		expect.soft(safety).toEqual([pictured("L")]);
	});

	it.each(["earlier writer", "queued successor", "issued rename"])("reservation order with %s", async arm => {
		const earlier = arm === "earlier writer", issued = arm === "issued rename", successor = !earlier && !issued;
		const ids = ["pic", "middle", "last"];
		const { d, files, store, host, rec } = await kept(fallback, A, ids);
		const path = (id: string) => F + "/p1+" + id + ".hwi";
		const source = (id: string) => F + "/old+" + id + ".hwi";
		const originals = ids.map(id => bytes(files.get(source(id))));
		const initial = files.get(LIVE);
		const first = pausePoint(), second = pausePoint();
		const append = d.appendBinary.bind(d), rename = d.rename.bind(d);
		const events: unknown[] = [];
		const moves: { from: string; to: string }[] = [];
		let held = "", queued = "", preserving = false;
		const preserve = store.preserve.bind(store);
		vi.spyOn(store, "preserve").mockImplementationOnce(async (id, tag) => {
			preserving = true;
			events.push({ preserve: id, tag });
			return preserve(id, tag);
		});
		vi.spyOn(d, "appendBinary").mockImplementation(async (file, data) => {
			const value = bytes(data);
			events.push({ append: file, value });
			if (!issued && !held) {
				held = file;
				await first.wait();
			} else if (successor && !queued && value?.[0] === 9) {
				queued = file;
				await second.wait();
			}
			return append(file, data);
		});
		vi.spyOn(d, "rename").mockImplementation(async (from, to) => {
			if (to.endsWith(".hwi")) {
				moves.push({ from, to });
				events.push({ rename: from, to });
				if (issued && !held && to === beside) {
					held = from;
					await first.wait();
				}
			}
			return rename(from, to);
		});
		const getPictures = host.picturesFor!.bind(host);
		const jobs: Promise<void>[] = [];
		const finished: string[] = [];
		const checks: Record<string, number> = {};
		const send = (writer: string, names: string[]) => {
			const text = serializePage({ ...notePage(["K"]), pageId: "old", images: names.map((id,z) => ({ ...IMG, id, z })) });
			jobs.push(getPictures(rec)!.carry(text, () => { checks[writer] = (checks[writer] ?? 0) + 1; }).then(() => {
				finished.push(writer);
				events.push({ finished: writer });
			}));
		};
		let carry = "pending", decision = "pending";
		host.picturesFor = r => {
			const service = getPictures(r)!;
			return { ...service, carry: (...args) => service.carry(...args).then(
				() => { carry = "done"; },
				error => { carry = "refused"; events.push({ refusal: String(error) }); throw error; },
			) };
		};
		if (earlier) { send("prior", ["middle"]); await first.paused; }
		const taking = applyForkDecision(host, rec, "take-theirs").then(out => { decision = out.kind; return out; });
		const state = (time: string) => {
			const point = { time, held, queued, preserving, carry, decision, finished: [...finished], checks: { ...checks },
				names: ids.map(id => bytes(files.get(path(id)))), moves: [...moves] };
			events.push(point);
			return point;
		};
		try {
			if (!earlier) expect(await Promise.race([first.paused, taking])).toBeUndefined();
			await vi.advanceTimersByTimeAsync(0);
			send("waiting", earlier ? ["middle"] : issued ? ["pic"] : ["last", "middle"]);
			if (!successor) send("independent", earlier ? ["last"] : ["last", "middle"]);
			await vi.advanceTimersByTimeAsync(4999);
			const before = state("4999");
			expect(before.checks.waiting).toBeGreaterThan(0);
			if (!successor) expect(before.checks.independent).toBeGreaterThan(0);
			expect(before.names).toEqual([null, null, null]);
			expect(before.finished).toEqual([]);
			expect(before.preserving).toBe(false);
			expect(before.moves).toEqual(issued ? [{ from: held, to: beside }] : []);
			await vi.advanceTimersByTimeAsync(2);
			const deadline = state("5001");
			expect(deadline.preserving).toBe(true);
			expect(deadline.finished).not.toContain("waiting");
			if (earlier) {
				expect(deadline.names[1]).toBeNull();
				expect(deadline.finished).not.toContain("prior");
			}
			if (issued) {
				expect(deadline.names[0]).toBeNull();
				expect(deadline.moves.filter(m => m.to === beside)).toEqual([{ from: held, to: beside }]);
				expect(deadline.decision).toBe("pending");
			}
			if (successor) expect.soft(deadline.queued).toMatch(/\/\+image-.*\.tmp$/);
			else {
				expect.soft(deadline.finished).toContain("independent");
				expect.soft(deadline.names[2]).toEqual([9, 10]);
			}
			if (!issued) expect.soft(deadline.decision).toBe("applied");
			if (successor) {
				first.resume();
				await vi.advanceTimersByTimeAsync(0);
				expect(carry).toBe("refused");
				expect(files.has(held)).toBe(false);
			}
			send("future", [issued ? "pic" : "middle"]);
			await vi.advanceTimersByTimeAsync(0);
			const pending = state("successor still held");
			expect(pending.checks.future).toBeGreaterThan(0);
			expect(pending.finished).not.toContain("future");
			expect(pending.names[issued ? 0 : 1]).toBeNull();
		} finally {
			first.resume();
			second.resume();
			await vi.advanceTimersByTimeAsync(0);
		}
		const out = await taking;
		await Promise.all(jobs);
		await vi.advanceTimersByTimeAsync(0);
		const final = state("released");
		const copies = [...files.keys()].filter(p => p.endsWith("-restore.json"));
		const live = await cold(d), safety = await Promise.all(copies.map(p => cold(d, NOTE_ID, p)));
		const leftovers = [...files.keys()].filter(p => p.includes("/+image-"));
		const listed = (await scanForForks(host, F)).some(r => r.incomingPath === COPY);

		expect(out).toMatchObject({ kind: "applied", wrote: true, stillListed: false });
		expect(listed).toBe(false);
		expect(originals).toEqual([A, [7, 8], [9, 10]]);
		expect(ids.map(id => bytes(files.get(source(id))))).toEqual(originals);
		expect(bytes(files.get(fallback))).toEqual(A);
		expect(final.names).toEqual(originals);
		expect(live.strokes).toEqual(["K"]);
		expect(live.images.map(im => im.id)).toEqual(ids);
		expect(live.served).toEqual(A);
		expect(copies.map(p => files.get(p))).toEqual([initial]);
		expect(safety).toEqual([pictured("L")]);
		expect(leftovers).toEqual([]);
		expect({ moves: moves.map(m => m.to).sort(), safety: bytes(files.get(F + "/trash/p1+pic.hwi")) }).toEqual({ moves: [...ids.map(path), F + "/trash/p1+pic.hwi"].sort(), safety: A });
		if (earlier) expect(moves.find(m => m.to === path("middle"))?.from).toBe(held);
		if (issued) expect(moves.find(m => m.to === beside)?.from).toBe(held);
		if (successor) {
			expect(moves.some(m => m.from === held)).toBe(false);
			expect(moves.find(m => m.to === path("last"))?.from).toBe(queued);
		}
		expect(finished).toContain("future");
		expect(finished).toContain("waiting");
	});

	it.each([
		[fallback, "apply"], [fallback, "lock"], [beside, "apply"], [beside, "lock"],
	])("keeps the picture served from %s on %s", async (source, action) => {
		const { d, files, host, rec } = await kept(source, B);
		const before = pageBytes(d);
		const locked = action === "lock";
		const servedPath = host.servedPath!.bind(host);
		let checks = 0;
		host.servedPath = async id => {
			const path = await servedPath(id);
			if (++checks === 2 && locked) host.duplicateLocked = () => true;
			return path;
		};
		const out = await applyForkDecision(host, rec, "take-theirs");
		const live = await cold(d);
		const copies = [...files.keys()].filter(p => p.startsWith(F + "/trash/") && p.endsWith("-restore.json"));
		const safety = await Promise.all(copies.map(path => cold(d, NOTE_ID, path)));
		const sources = [bytes(files.get(source)), bytes(files.get(incoming))];
		const listed = (await scanForForks(host, F)).some(r => r.incomingPath === COPY);

		expect.soft(sources).toEqual([A, B]);
		expect.soft(live).toEqual(pictured(locked ? "L" : "K"));
		if (locked) {
			expect(checks).toBeGreaterThanOrEqual(2);
			expect(out).toMatchObject({ kind: "refused", wrote: false, stillListed: true });
			expect(pageBytes(d)).toEqual(before);
			expect(listed).toBe(true);
			expect(safety).toEqual([]);
		} else {
			expect(out).toMatchObject({ kind: "applied", wrote: true, stillListed: false });
			expect.soft(safety).toEqual([pictured("L")]);
			expect(copies.map(p => files.get(p))).toEqual([before.live]);
		}
	});

	it.each([
		["read", "pick"], ["append", "pick"], ["reject append", "pick"], ["rename", "pick"],
		["read", "pen"], ["append", "pen"], ["reject append", "pen"], ["rename", "pen"],
	])("stalls the first %s through the limit during %s", async (step, arm) => {
		const { d, files, store, ink, host, rec } = await kept(fallback, A);
		const pen = arm === "pen";
		if (pen) await ink.ensureLoaded(NOTE);
		expect(files.has(beside)).toBe(false);
		const stop = pausePoint();
		const readBinary = d.readBinary.bind(d);
		const append = d.appendBinary.bind(d);
		const rename = d.rename.bind(d);
		const moves: string[] = [];
		let held = "", rejected = false;
		if (step === "read") {
			vi.spyOn(d, "readBinary").mockImplementationOnce(async path => {
				held = path;
				await stop.wait();
				return readBinary(path);
			});
		} else if (step !== "rename") {
			vi.spyOn(d, "appendBinary").mockImplementationOnce(async (path, data) => {
				held = path;
				await stop.wait();
				if (step === "reject append") {
					rejected = true;
					throw new Error("append rejected after release");
				}
				return append(path, data);
			});
		}
		vi.spyOn(d, "rename").mockImplementation(async (from, to) => {
			if (to === beside) {
				moves.push(from);
				if (step === "rename" && !held) {
					held = from;
					await stop.wait();
				}
			}
			return rename(from, to);
		});

		const preserve = store.preserve.bind(store);
		const read = d.read.bind(d);
		let preserving = false;
		let firstSave: Promise<boolean> | undefined, otherSave: Promise<void> | undefined;
		vi.spyOn(store, "preserve").mockImplementationOnce(async (id, tag) => {
			preserving = true;
			return preserve(id, tag);
		});
		vi.spyOn(d, "read").mockImplementation(async path => {
			const text = await read(path);
			if (pen && preserving && path === LIVE && !firstSave) {
				ink.commit(NOTE, noteStroke("later", 50));
				firstSave = store.flushPage(NOTE_ID);
				otherSave = store.saveNow("p2", { ...notePage(["separate"]), pageId: "p2" });
			}
			return text;
		});

		const first = applyForkDecision(host, rec, "take-theirs");
		let second: typeof first | undefined;
		let beforeRelease: string[] = [];
		const status = <T,>(work: Promise<T> | undefined) => work
			? Promise.race([work, Promise.resolve("pending")]) : "absent";
		try {
			expect(await Promise.race([stop.paused, first])).toBeUndefined();
			if (step === "read") expect(held).toBe(incoming);
			else expect(held).toMatch(/^\.handwriting\/\+image-.*\.tmp$/);
			await vi.advanceTimersByTimeAsync(4999);
			expect.soft(preserving).toBe(false);
			await vi.advanceTimersByTimeAsync(2);
			const result = await status(first);
			const live = await cold(d);
			const p1 = await status(firstSave);
			const p2 = await status(otherSave);
			const separate = idsIn(d, F + "/p2.json");
			if (!pen && step !== "rename") {
				const next = F + "/p1.conflict-1702.json";
				d.externalWrite(next, serializePage({ ...notePage(["next"]), pageId: "old", images: [IMG] }));
				const choice = (await scanForForks(host, F)).find(r => r.incomingPath === next);
				expect(choice).toMatchObject({ kept: true, pageId: NOTE_ID });
				second = applyForkDecision(host, choice!, "take-theirs");
				await vi.advanceTimersByTimeAsync(0);
			}
			const nextResult = await status(second);
			const after = await cold(d);
			beforeRelease = moves.slice();

			expect.soft(preserving).toBe(true);
			if (pen) {
				expect.soft(p2).toBeUndefined();
				expect.soft(separate).toEqual(["separate"]);
			}
			if (step === "rename") {
				expect(moves).toEqual([held]);
				expect(files.has(beside)).toBe(false);
			} else if (pen) {
				expect.soft(p1).toBe(true);
				expect.soft(live).toEqual(pictured("L", "later"));
				expect.soft(result).toMatchObject({ kind: "refused", stillListed: true, wrote: false });
			} else {
				expect.soft(result).toMatchObject({ kind: "applied", wrote: true });
				expect.soft(live).toEqual(pictured("K"));
				expect.soft(nextResult).toMatchObject({ kind: "applied", wrote: true });
				expect.soft(after).toEqual(pictured("next"));
			}
		} finally {
			stop.resume();
			await vi.advanceTimersByTimeAsync(0);
		}
		const out = await first;
		const next = await second;
		const p1 = await firstSave;
		await otherSave;
		const final = await cold(d);
		const listed = (await scanForForks(host, F)).some(r => r.incomingPath === COPY);
		const copies = [...files.keys()].filter(p => p.startsWith(F + "/trash/") && p.endsWith("-restore.json"));
		const safety = await Promise.all(copies.map(path => cold(d, NOTE_ID, path)));

		expect.soft(rejected).toBe(step === "reject append");
		expect.soft([...files.keys()].filter(p => p.includes("/+image-"))).toEqual([]);
		expect.soft(moves).toHaveLength(1);
		if (step === "rename") expect.soft(moves).toEqual([held]);
		else {
			expect.soft(moves).not.toContain(held);
			if (step === "read") expect.soft(moves).toEqual(beforeRelease);
		}
		expect.soft([bytes(files.get(fallback)), bytes(files.get(incoming))]).toEqual([A, A]);
		expect.soft(safety).toEqual(next?.wrote ? [pictured("L"), pictured("K")] : [pictured("L")]);
		if (pen) {
			expect(out).toMatchObject({ kind: "refused", stillListed: true, wrote: false });
			expect(listed).toBe(true);
			expect(p1).toBe(true);
			expectSavedStrokes(d, [noteStroke("L"), noteStroke("later", 50)]);
			expect(final).toEqual(pictured("L", "later"));
		} else {
			expect(out).toMatchObject({ kind: "applied", wrote: true });
			expect(final).toEqual(pictured(next?.wrote ? "next" : "K"));
		}
	});

	it.each([
		["open", "repair"], ["open", "claim"], ["closed", "repair"], ["closed", "claim"],
		["open", "settled claim"], ["closed", "settled claim"],
		["open", "quiet"], ["open", "duplicate"], ["open", "mark"],
	])("recovers with the destination %s during %s", async (state, step) => {
		const d = disk("none").d as BinaryDisk;
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		const repairs = new Set<{ path: string }>();
		const sources = replaceHost(d, store, repairs);
		const source = pictureCopy(d);
		const row = await sourceRow(d, sources, source);
		const original = new Map(d.files);
		const other = "other.md", duplicate = "duplicate.md", fresh = "fresh";
		const live = F + "/fresh.json";
		const ids = new Map([[NOTE, NOTE_ID]]);
		const carry = pausePoint(), claim = pausePoint();
		let operation: Promise<void> | undefined;
		inlineInk.host!.readPageId = path => ids.get(path) ?? null;
		const append = d.appendBinary.bind(d);
		vi.spyOn(d, "appendBinary").mockImplementationOnce(async (path, data) => {
			await carry.wait();
			return append(path, data);
		});
		let created = "";
		const host = await recoveryFixture(d, store, sources, path => { created = path; }, path => inlineInk.ensureLoaded(path), ids);
		inlineInk.host!.claimId = async (path, proposed) => {
			await claim.wait();
			return host.claimOther(path, proposed);
		};
		const recovery = recoverRow(row, host);
		try {
			expect(await Promise.race([carry.paused, recovery])).toBeUndefined();
			expect(host.createNote).toHaveBeenCalledOnce();
			expect(ids.get(created)).toBe(fresh);
			expect(d.files.has(live)).toBe(false);
			if (state === "open") {
				await inlineInk.ensureLoaded(created);
				await inlineInk.record(created).loadInFlight;
				expect(inlineInk.record(created)).toMatchObject({ pageId: fresh, load: "yes", strokes: [] });
				expect(inlineInk.noteRestoreBlock(fresh, repairs, true)).toBe("writable");
			}
			expect(host.noteOpen!(fresh)).toBe(state === "open");
			if (step === "repair") operation = startOtherRepair(store, repairs, other, claim.wait());
			if (step === "claim" || step === "settled claim") {
				await inlineInk.ensureLoaded(other);
				inlineInk.commit(other, noteStroke("unrelated"));
				expect(inlineInk.record(other).claimInFlight).not.toBeNull();
				expect(inlineInk.record(other).pageId).toBeFalsy();
				if (step === "settled claim") {
					claim.resume();
					await verifyFirstClaim(d, other, "unrelated");
				}
			}
			if (step === "duplicate") {
				d.externalWrite(duplicate, d.files.get(created)!);
				ids.set(duplicate, fresh);
				await inlineInk.ensureLoaded(duplicate);
				await inlineInk.record(duplicate).loadInFlight;
				expect(inlineInk.noteRestoreBlock(fresh, repairs)).toBe("shared");
			}
			if (step === "mark") {
				inlineInk.commit(created, noteStroke("mine", 50));
				expect(await store.flushPage(fresh)).toBe(true);
				expect(idsIn(d, live)).toEqual(["mine"]);
			}
			const before = d.files.get(live);
			const block = inlineInk.noteRestoreBlock(fresh, repairs);
			carry.resume();
			const result = await recovery;
			const reopened = await cold(d, fresh);
			const pane = { strokes: inlineInk.strokes(created).map(s => s.id), images: inlineInk.images(created) };
			const saved = bytes((d.files as Map<string, string | ArrayBuffer>).get(F + "/fresh+pic.hwi"));
			const copies = [...d.files.keys()].filter(p => p.startsWith(F + "/trash/fresh-") && p.endsWith(".json")).map(p => idsIn(d, p));
			const intact = [...original].every(([path, data]) => d.files.get(path) === data);

			for (const [path, data] of original) expect.soft(d.files.get(path)).toEqual(data);
			expect.soft(saved).toEqual([8, 9]);
			if (step === "claim") {
				expect(block).toBe("claiming");
				expect(inlineInk.record(other).claimInFlight).not.toBeNull();
				expect(result).toEqual({ recovered: false, reason: RECOVER_WORDS.notFinished });
				expect(host.openNote).not.toHaveBeenCalled();
				expect(pane).toEqual({ strokes: [], images: [] });
				expect(reopened).toEqual({ strokes: [], images: [], served: null });
				expect(d.files.has(live)).toBe(false);
				expect(copies).toEqual([]);
				claim.resume();
				await verifyFirstClaim(d, other, "unrelated");
				expect(await cold(d, fresh)).toEqual({ strokes: [], images: [], served: null });
				expect(d.files.get(created)).toBe("---\nhandwriting-page-id: fresh\n---\n");
			} else if (step === "duplicate" || step === "mark") {
				expect.soft(result.recovered).toBe(false);
				expect.soft(host.openNote).not.toHaveBeenCalled();
				expect.soft(d.files.get(live)).toBe(before);
				const strokes = step === "mark" ? ["mine"] : [];
				expect.soft(pane).toEqual({ strokes, images: [] });
				expect.soft(reopened).toEqual({ strokes, images: [], served: null });
				if (step === "duplicate") expect(inlineInk.strokes(duplicate)).toEqual([]);
			} else {
				expect.soft(result).toMatchObject({ recovered: true, pageId: fresh, path: created });
				expect.soft(host.openNote).toHaveBeenCalledOnce();
				expect.soft(pane).toEqual({ strokes: ["k1"], images: [IMG] });
				expect.soft(reopened).toEqual({ strokes: ["k1"], images: [IMG], served: [8, 9] });
				if (step === "settled claim") await verifyFirstClaim(d, other, "unrelated");
			}
		} finally {
			carry.resume();
			claim.resume();
			await operation;
			repairs.clear();
			await vi.advanceTimersByTimeAsync(0);
			for (const path of [other, duplicate, created]) if (path) inlineInk.handleDelete(path);
		}
	});

	it.each(["queued", "late"])("protects the new note from recovery with a %s mark", async step => {
		const d = disk("none").d as BinaryDisk;
		const files = d.files as Map<string, string | ArrayBuffer>;
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		const sources = replaceHost(d, store);
		const source = pictureCopy(d);
		const row = await sourceRow(d, sources, source);
		const original = new Map(files);
		const fresh = "fresh", live = F + "/fresh.json";
		const carry = pausePoint(), preserving = pausePoint();
		let created = "";
		const readId = (path: string) => /^handwriting-page-id: (\S+)$/m.exec(d.files.get(path) ?? "")?.[1] ?? null;
		inlineInk.host!.readPageId = readId;
		const host = {
			...await recoveryFixture(d, store, sources, path => { created = path; }, path => inlineInk.ensureLoaded(path)),
			pathForNote: (id: string) => readId(created) === id ? created : null,
		};
		const append = d.appendBinary.bind(d);
		vi.spyOn(d, "appendBinary").mockImplementationOnce(async (path, data) => {
			await carry.wait();
			return append(path, data);
		});
		const preserve = vi.spyOn(store, "preserve");
		const load = store.load.bind(store);
		const reads: (string[] | null)[] = [];
		vi.spyOn(store, "load").mockImplementation(async (id, options) => {
			const loaded = await load(id, options);
			if (id === fresh && options?.restore === false) reads.push(loaded?.data.strokes.map(s => s.id) ?? null);
			return loaded;
		});
		const exists = d.exists.bind(d);
		if (step === "late") vi.spyOn(d, "exists").mockImplementation(async path => {
			if (path === live && preserve.mock.calls.length) await preserving.wait();
			return exists(path);
		});
		seen.handed.length = seen.ended.length = 0;
		const recovery = recoverRow(row, host);
		try {
			expect(await Promise.race([carry.paused, recovery])).toBeUndefined();
			expect(host.createNote).toHaveBeenCalledOnce();
			const note = d.files.get(created);
			expect(readId(created)).toBe(fresh);
			await inlineInk.ensureLoaded(created);
			const record = inlineInk.record(created);
			await record.loadInFlight;
			expect(record).toMatchObject({ pageId: fresh, load: "yes", strokes: [] });
			expect(inlineInk.noteRestoreBlock(fresh, [], true)).toBe("writable");
			const history = record.historyIdentity;
			reads.length = 0;
			if (step === "late") {
				carry.resume();
				expect(await Promise.race([preserving.paused, recovery])).toBeUndefined();
				expect(preserve).toHaveBeenCalledWith(fresh, "restore");
				expect(reads).toEqual([null]);
			} else {
				expect(preserve).not.toHaveBeenCalled();
			}
			expect(store.hasQueuedWrite(fresh)).toBe(false);
			expect(files.has(live)).toBe(false);
			inlineInk.commit(created, noteStroke("mine", 50));
			const observe = () => {
				const pending = store.pending.get(fresh);
				const current = inlineInk.byPath.get(created);
				return {
					id: readId(created), recordId: current?.pageId, sameRecord: current === record,
					sameHistory: current?.historyIdentity === history, strokes: inlineInk.strokes(created).map(s => s.id),
					images: inlineInk.images(created).slice(), queued: store.hasQueuedWrite(fresh),
					inFlight: store.inFlight.has(fresh), pending: pending ? serializePage(pending) : null,
					disk: d.files.get(live) ?? null, opens: host.openNote.mock.calls.length,
				};
			};
			const mine = { id: fresh, recordId: fresh, sameRecord: true, sameHistory: true, strokes: ["mine"], images: [], opens: 0 };
			const drawn = observe();
			expect(drawn).toMatchObject({ ...mine, queued: true, inFlight: false, disk: null });
			expect(drawn.pending).not.toBeNull();
			expect(parsePage(drawn.pending!, fresh).data.strokes.map(s => s.id)).toEqual(["mine"]);
			carry.resume();
			preserving.resume();
			const result = await recovery;
			const decision = observe();
			await drain();
			const final = observe();
			const reopened = await cold(d, fresh);
			const copies = [...d.files.keys()].filter(p => p.startsWith(F + "/trash/fresh-") && p.endsWith(".json"))
				.map(path => ({ path, strokes: idsIn(d, path), data: d.files.get(path) }));
			const picture = bytes(files.get(F + "/fresh+pic.hwi"));
			const kept = await cold(d, NOTE_ID, source);

			for (const [path, data] of original) expect.soft(files.get(path)).toEqual(data);
			expect.soft(d.files.get(created)).toBe(note);
			expect.soft(kept).toEqual({ strokes: ["k1"], images: [IMG], served: [8, 9] });
			expect.soft(picture).toEqual([8, 9]);
			expect.soft(result.recovered).toBe(false);
			expect.soft(host.openNote).not.toHaveBeenCalled();
			expect.soft(seen.handed).toEqual([]);
			expect.soft(decision).toMatchObject(mine);
			expect.soft(decision.pending ?? decision.disk).toBe(drawn.pending);
			expect.soft(final).toMatchObject({ ...mine, queued: false, inFlight: false, pending: null, disk: drawn.pending });
			expect.soft(reopened).toEqual({ strokes: ["mine"], images: [], served: null });
			for (const copy of copies) expect.soft(copy.data).toBe(drawn.pending);
		} finally {
			carry.resume();
			preserving.resume();
			if (created) inlineInk.handleDelete(created);
		}
	});

	async function recoveryPane(path: string) {
		const { InkOverlayPlugin: Overlay } = await import("../inline/InkOverlay");
		const { EditorState } = await import("@codemirror/state");
		const { history } = await import("@codemirror/commands");
		const { inkHistorySupport } = await import("../inline/InkHistory");
		const noop = () => {};
		const win = {
			requestAnimationFrame: () => 1, cancelAnimationFrame: noop, setTimeout: () => 0, clearTimeout: noop,
			devicePixelRatio: 1, getComputedStyle: () => ({ fontSize: "16px" }),
		};
		const classList = { add: noop, remove: noop, contains: () => false, toggle: noop };
		const dom = { isConnected: true, ownerDocument: { defaultView: win }, parentElement: null, closest: () => null, classList };
		const scrollDOM = { addEventListener: noop, removeEventListener: noop, classList };
		const state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport()] });
		const pane = new Overlay({ dom, scrollDOM, contentDOM: {}, state } as never);
		Object.assign(pane, {
			container: { remove: noop, setCssStyles: noop }, scale: 1, cssScale: 1, filePath: () => path,
			camera: { screenToWorld: (x: number, y: number) => ({ x, y }), snapshot: { x: 0, y: 0, zoom: 1 } },
			redrawSelectionUI: noop, refreshStrip: noop, retirePanSettle: noop, indexDirty: true,
			scheduleRepaint: noop, repaintPath: noop, frontierCache: { invalidate: noop },
			frame: { locked: true, cancel() { this.locked = false; }, end() { this.locked = false; } },
			router: { abandonActiveStroke: () => false, finishActiveStroke: noop, dispose: noop, refreshRect: noop },
			selectionDeleteKeys: { reset: noop }, clearSnapPreview: noop, hidePenCursor: noop, hideEraserCursor: noop,
			hideSpaceCursor: noop, hideLassoCursor: noop, clearSpaceFeedback: noop, stopFrameTicker: noop, updateExtent: noop,
			mobileTools: null, noteZoomControls: null, damage: { addRect: noop, addAll: noop },
			handleResize: noop, updateHandwritingPageClass: noop,
			wet: { clear: noop }, highlightWet: { clear: noop }, highlightWetCanvas: { setCssStyles: noop },
			tail: { clearAll: noop, clear: noop, prepareLive: noop }, activeWet: { clearStroke: noop }, cssWidth: 800, cssHeight: 600,
		});
		Object.defineProperty(pane, "emptyNotice", { value: { claim: noop, forgetAll: noop } });
		return pane;
	}

	it.each(["host callback", "held whole-stroke erase"])("recovery veto after gesture teardown with %s", async step => {
		const held = step === "held whole-stroke erase";
		const d = disk("none").d as BinaryDisk;
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		const sources = replaceHost(d, store);
		const source = pictureCopy(d);
		const row = await sourceRow(d, sources, source);
		const original = new Map(d.files);
		const fresh = "fresh", live = F + "/fresh.json";
		const carry = pausePoint();
		const append = d.appendBinary.bind(d);
		vi.spyOn(d, "appendBinary").mockImplementationOnce(async (path, data) => {
			await carry.wait();
			return append(path, data);
		});
		const readId = (path: string) => /^handwriting-page-id: (\S+)$/m.exec(d.files.get(path) ?? "")?.[1] ?? null;
		inlineInk.host!.readPageId = readId;
		let created = "", returned = false;
		const ids = () => inlineInk.strokes(created).map(s => s.id);
		const afterEnd: { strokes: string[]; handed: number; queued: boolean }[] = [];
		const checks: { ended: number; handed: number; returned: boolean }[] = [];
		const refusal = vi.fn(() => {
			const atCheck = { ended: afterEnd.length, handed: seen.handed.length, returned };
			checks.push(atCheck);
			throw new Error("recovery veto");
		});
		const restore = sources.restoreOpen!.bind(sources);
		const host = {
			...await recoveryFixture(d, store, sources, path => { created = path; }, path => inlineInk.ensureLoaded(path)),
			pathForNote: (id: string) => readId(created) === id ? created : null,
			restoreOpen: vi.fn((id: string, data: PageData, ask?: () => void) => {
				const pending = restore(id, data, held ? ask : () => { ask?.(); refusal(); });
				returned = true;
				return pending;
			}),
		};
		const swap = vi.spyOn(inlineInk, "restoreRevision");
		const renew = vi.spyOn(inlineInk, "renewHistoryIdentity");
		const save = vi.spyOn(store, "saveNow");
		const schedule = vi.spyOn(store, "schedule");
		seen.handed.length = seen.ended.length = 0;
		let pane: InkOverlayPlugin | undefined;
		const recovery = recoverRow(row, host);
		try {
			expect(await Promise.race([carry.paused, recovery])).toBeUndefined();
			expect(readId(created)).toBe(fresh);
			await inlineInk.ensureLoaded(created);
			const record = inlineInk.record(created);
			await record.loadInFlight;
			expect(record).toMatchObject({ pageId: fresh, load: "yes", strokes: [] });
			expect(inlineInk.noteRestoreBlock(fresh, [], true)).toBe("writable");
			const history = record.historyIdentity;
			if (held) inlineInk.commit(created, noteStroke("mine", 50));
			const before = ids();
			expect(before).toEqual(held ? ["mine"] : []);
			pane = await recoveryPane(created);
			expect(instances.has(pane)).toBe(true);
			const end = pane.endLiveGestureForHistory.bind(pane);
			vi.spyOn(pane, "endLiveGestureForHistory").mockImplementation(() => {
				end();
				afterEnd.push({ strokes: ids(), handed: seen.handed.length, queued: store.hasQueuedWrite(fresh) });
			});
			if (held) {
				pane.mode = "erase";
				pane.eraseWhole = true;
				pane.eraseFrom = [...inlineInk.strokes(created)];
				pane.eraseHistoryIdentity = inlineInk.captureHistoryIdentity(created);
				pane.eraseAt({ x: 55, y: 15, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
				expect(pane.erased.map(e => e.stroke.id)).toEqual(["mine"]);
			}
			const atResume = ids();
			expect(atResume).toEqual([]);
			carry.resume();
			const result = await recovery;
			const endedInHost = afterEnd.length;
			if (held && !result.recovered && !endedInHost) pane.endLiveGestureForHistory();
			await drain();
			const reopened = await cold(d, fresh);
			const copies = [...d.files.keys()].filter(p => p.startsWith(F + "/trash/fresh-") && p.endsWith(".json"))
				.map(path => ({ path, strokes: idsIn(d, path) }));
			const saves = [...schedule.mock.calls, ...save.mock.calls].filter(([id, data]) =>
				id === fresh && data.strokes.some(s => s.id === "k1")).length;
			const picture = bytes((d.files as Map<string, string | ArrayBuffer>).get(F + "/fresh+pic.hwi"));
			const sameHistory = inlineInk.byPath.get(created)?.historyIdentity === history;

			for (const [path, data] of original) expect.soft(d.files.get(path)).toEqual(data);
			expect.soft(readId(created)).toBe(fresh);
			expect.soft(picture).toEqual([8, 9]);
			if (!held) {
				expect.soft(host.restoreOpen).toHaveBeenCalledOnce();
				expect.soft(endedInHost).toBe(1);
				expect.soft(refusal).toHaveBeenCalledOnce();
				expect.soft(checks).toEqual([{ ended: 1, handed: 0, returned: false }]);
				expect.soft(d.files.has(live)).toBe(false);
			}
			expect.soft(afterEnd).toEqual([{ strokes: before, handed: 0, queued: held }]);
			expect.soft(result.recovered).toBe(false);
			expect.soft(seen.handed).toEqual([]);
			expect.soft(swap).not.toHaveBeenCalled();
			expect.soft(saves).toBe(0);
			expect.soft(renew).not.toHaveBeenCalled();
			expect.soft(sameHistory).toBe(true);
			expect.soft(host.openNote).not.toHaveBeenCalled();
			expect.soft(ids()).toEqual(before);
			expect.soft(reopened).toEqual({ strokes: before, images: [], served: null });
		} finally {
			carry.resume();
			if (pane) {
				try { pane.destroy(); } catch { }
				instances.delete(pane);
			}
			if (created) inlineInk.handleDelete(created);
		}
	});

	it.each([
		["before claim", "open", "replacement"], ["before claim", "closed", "replacement"],
		["during transfer", "open", "replacement"], ["during transfer", "closed", "replacement"],
		["before claim", "open", "original"], ["before claim", "closed", "original"],
		["during transfer", "open", "original"], ["during transfer", "closed", "original"],
	])("same-path recovery identity %s with %s %s", async (when, route, target) => {
		const { TFile } = await import("obsidian");
		const { PageIdIndex } = await import("../model/PageIdIndex");
		const { parseMarkdownPage } = await import("../model/MarkdownPage");
		type File = import("obsidian").TFile;
		const d = disk("none").d as BinaryDisk;
		const files = d.files as Map<string, string | ArrayBuffer>;
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		const bodies = new Map<File, string>();
		const byPath = new Map<string, File>();
		const opened: string[] = [];
		const processed: { file: string; input: string; output?: string }[] = [];
		const steps: { stage: string; file: string; markdown: string; mtime: number | undefined }[] = [];
		let created!: File, replacement: File | undefined;
		const name = (file?: File) => !file ? "absent" : file === created ? "original" : "replacement";
		const makeFile = (path: string) => Object.assign(Object.create(TFile.prototype) as File, { path });
		const observe = (stage: string) => {
			const file = byPath.get(created.path)!;
			steps.push({ stage, file: name(file), markdown: bodies.get(file)!, mtime: d.mtimes.get(created.path) });
		};
		const change = (stage: string) => {
			observe("before " + stage);
			if (target === "replacement") {
				const path = created.path;
				const mtime = d.mtimes.get(path)!;
				const text = when === "before claim" ? claimedBody() : bodies.get(created)!;
				replacement = makeFile(path);
				bodies.set(replacement, text);
				byPath.set(path, replacement);
				d.externalWrite(path, text);
				d.setMtime(path, mtime);
			}
			observe("after " + stage);
		};
		const vault = {
			adapter: d,
			getFileByPath: (path: string) => byPath.get(path) ?? null,
			create(path: string, text: string) {
				created = makeFile(path);
				bodies.set(created, text);
				byPath.set(path, created);
				d.externalWrite(path, text);
				observe("created");
				const result = Promise.resolve(created);
				if (when === "before claim") void result.then(() => change("creation"));
				return result;
			},
			async process(file: File, apply: (text: string) => string) {
				const input = bodies.get(file)!;
				const call: typeof processed[number] = { file: name(file), input };
				processed.push(call);
				const output = apply(input);
				call.output = output;
				if (input !== output) {
					bodies.set(file, output);
					if (byPath.get(file.path) === file) d.externalWrite(file.path, output);
				}
				return output;
			},
		};
		const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
		const pageIds = new PageIdIndex();
		Object.assign(plugin, {
			app: {
				vault,
				fileManager: { getNewFileParent: () => ({ path: "" }) },
				workspace: { getLeaf: () => ({ openFile: async (file: File) => { opened.push(name(file)); } }) },
				metadataCache: {
					getFileCache(file: File) {
						const id = parseMarkdownPage(bodies.get(file)!).pageId;
						return id ? { frontmatter: { "handwriting-page-id": id } } : null;
					},
				},
			},
			store, pageIds, pageIdWatchReady: false, resolvingDuplicates: new Set(), declaimTimers: new Map(),
			pdfStore: new PdfInkStore(), pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
		});
		inlineInk.host!.readPageId = path => plugin.notePageId(path);
		const sources = replaceHostFor(plugin, lookups({ [NOTE_ID]: [NOTE] }));
		const source = pictureCopy(d);
		const row = await sourceRow(d, sources, source);
		const original = new Map(files);
		const host = recoverHostFor(plugin, sources);
		const minted = vi.spyOn(host, "newPageId");
		const proposed = () => minted.mock.results[0]!.value as string;
		const claimedBody = () => "---\nhandwriting-page-id: " + proposed() + "\n---\n";
		const claim = vi.spyOn(plugin, "claimNotePageId");
		const save = vi.spyOn(store, "saveNow");
		const swap = vi.spyOn(inlineInk, "restoreRevision");
		const renew = vi.spyOn(inlineInk, "renewHistoryIdentity");
		const carry = pausePoint();
		const append = d.appendBinary.bind(d);
		vi.spyOn(d, "appendBinary").mockImplementationOnce(async (path, data) => {
			await carry.wait();
			return append(path, data);
		});
		seen.ended.length = seen.handed.length = 0;
		const recovery = recoverRow(row, host);
		try {
			const reached = await Promise.race([carry.paused.then(() => true), recovery.then(() => false)]);
			expect(minted).toHaveBeenCalledOnce();
			const id = proposed();
			const path = created.path;
			const live = F + "/" + id + ".json", companion = F + "/" + id + "+pic.hwi";
			let history: symbol | undefined;
			if (reached) {
				observe("claim returned");
				expect(plugin.notePageId(path)).toBe(id);
				expect(d.files.has(live)).toBe(false);
				if (when === "during transfer") change("transfer");
				if (route === "open") {
					await inlineInk.ensureLoaded(path);
					const record = inlineInk.record(path);
					await record.loadInFlight;
					expect(record).toMatchObject({ pageId: id, load: "yes", strokes: [] });
					expect(inlineInk.noteRestoreBlock(id, [], true)).toBe("writable");
					history = record.historyIdentity;
				}
				expect(host.noteOpen!(id)).toBe(route === "open");
				observe("resume transfer");
			}
			carry.resume();
			const result = await recovery;
			await vi.advanceTimersByTimeAsync(0);
			observe("finished");
			const args = claim.mock.calls[0];
			const guard = args?.[2];
			const claimed = claim.mock.results[0] ? await Promise.resolve(claim.mock.results[0].value).catch(() => null) : null;
			const current = vault.getFileByPath(path);
			const pane = inlineInk.byPath.get(path);
			const sameHistory = history === undefined ? null : pane?.historyIdentity === history;
			const outputs = Object.fromEntries([...files].map(([p, data]) => [p, typeof data === "string" ? data : bytes(data)]));
			const reopened = await cold(d, id);
			const writes = save.mock.calls.map(([key, page]) => ({ key, data: serializePage(page) }));
			const guardFile = guard ? name(guard.file) : null;
			const changes = [...files.keys()].filter(p => !original.has(p) && p !== path);
			const saved = d.files.get(live);

			for (const [key, data] of original) expect.soft(files.get(key)).toEqual(data);
			expect.soft(steps[0]).toMatchObject({ file: "original", markdown: "" });
			expect.soft(store.hasQueuedWrite(id)).toBe(false);
			expect.soft(pane?.pageId).toBe(history === undefined ? undefined : id);
			expect.soft(d.files.get(path)).toBe(bodies.get(current!));
			if (target === "replacement") {
				expect.soft(result.recovered).toBe(false);
				expect.soft(opened).toEqual([]);
				expect.soft(seen.handed).toEqual([]);
				expect.soft(swap).not.toHaveBeenCalled();
				expect.soft(renew).not.toHaveBeenCalled();
				expect.soft(writes).toEqual([]);
				expect.soft(saved).toBeUndefined();
				expect.soft(changes.filter(p => p !== companion)).toEqual([]);
				if (when === "before claim") expect.soft(files.has(companion)).toBe(false);
				expect.soft(reopened).toEqual({ strokes: [], images: [], served: null });
				expect.soft(inlineInk.strokes(path)).toEqual([]);
				if (history !== undefined) expect.soft(sameHistory).toBe(true);
				if (when === "before claim" || reached) {
					expect(replacement).toBeDefined();
					expect(current).toBe(replacement);
					expect(current).not.toBe(created);
					expect(current?.path).toBe(created.path);
					expect(plugin.notePageId(path)).toBe(id);
					expect(bodies.get(replacement!)).toBe(claimedBody());
					expect(bodies.get(created)).toBe(when === "before claim" ? "" : claimedBody());
					const atChange = steps.find(s => s.stage === (when === "before claim" ? "after creation" : "after transfer"));
					expect(atChange).toMatchObject({ file: "replacement", markdown: claimedBody() });
					expect(atChange?.mtime).toBe(steps[steps.indexOf(atChange!) - 1]?.mtime);
					expect.soft(processed.filter(call => call.file === "replacement" && call.output !== undefined)).toEqual([]);
				}
			} else {
				expect(reached).toBe(true);
				expect(current).toBe(created);
				expect(plugin.notePageId(path)).toBe(id);
				expect(claim).toHaveBeenCalledOnce();
				expect(args?.slice(0, 2)).toEqual([path, id]);
				expect(claimed).toMatchObject({ pageId: id, content: claimedBody(), written: true });
				expect(processed).toEqual([{ file: "original", input: "", output: claimedBody() }]);
				expect(d.files.get(path)).toBe(claimedBody());
				expect(result).toMatchObject({ recovered: true, path, pageId: id });
				expect(opened).toEqual(["original"]);
				const expected = serializePage({ ...notePage(["k1"]), pageId: id, images: [IMG] });
				expect(writes).toEqual([{ key: id, data: expected }]);
				expect(saved).toBe(expected);
				expect(changes.sort()).toEqual([live, companion].sort());
				expect(bytes(files.get(companion))).toEqual([8, 9]);
				expect(reopened).toEqual({ strokes: ["k1"], images: [IMG], served: [8, 9] });
				expect(seen.handed).toEqual(route === "open" ? [id] : []);
				expect(swap).toHaveBeenCalledTimes(route === "open" ? 1 : 0);
				expect(renew).toHaveBeenCalledTimes(route === "open" ? 2 : 0);
				expect(sameHistory).toBe(route === "open" ? false : null);
			}
		} finally {
			carry.resume();
			if (created) inlineInk.handleDelete(created.path);
		}
	});

	it.each(["unrelated repair", "same repair", "settled claim", "colliding claim", "unresolved claim"])("a new note keeps the right ink during a %s", async kind => {
		const { TFile } = await import("obsidian");
		const { PageIdIndex } = await import("../model/PageIdIndex");
		const { parseMarkdownPage } = await import("../model/MarkdownPage");
		type File = import("obsidian").TFile;
		const d = disk("none").d as BinaryDisk;
		const files = d.files as Map<string, string | ArrayBuffer>;
		const store = new PageStore({ vault: { adapter: d } });
		attach(inlineInk, store);
		const other = "other.md", owner = "owner.md", unrelated = "page-owner";
		const body = (id: string) => "---\nhandwriting-page-id: " + id + "\n---\n";
		const pending = pausePoint(), carry = pausePoint();
		const byPath = new Map<string, File>();
		const make = (path: string, text: string) => {
			const file = Object.assign(Object.create(TFile.prototype) as File, { path, basename: path.slice(0,-3) });
			byPath.set(path, file);
			d.externalWrite(path, text);
			return file;
		};
		const competing = make(other, "");
		make(owner, body(unrelated));
		const opened: { path: string; original: boolean }[] = [];
		let created!: File;
		const vault = {
			adapter: d,
			getFileByPath: (path: string) => byPath.get(path) ?? null,
			getMarkdownFiles: () => [...byPath.values()],
			async create(path: string, text: string) {
				created = make(path,text);
				return created;
			},
			async process(file: File, apply: (text: string) => string) {
				if (file === competing) await pending.wait();
				const input = d.files.get(file.path)!;
				const output = apply(input);
				if (input !== output) d.externalWrite(file.path,output);
				return output;
			},
		};
		const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
		const pageIds = new PageIdIndex();
		pageIds.register(owner, unrelated);
		Object.assign(plugin, {
			app: {
				vault,
				fileManager: { getNewFileParent: () => ({ path: "" }) },
				workspace: { getActiveFile: () => null, getLeaf: () => ({ openFile: async (file: File) => {
					opened.push({path:file.path, original:file === created});
				} }) },
				metadataCache: {
					getFileCache(file: File) {
						const id = parseMarkdownPage(d.files.get(file.path) ?? "").pageId;
						return id ? { frontmatter: { "handwriting-page-id": id } } : null;
					},
					getCache(path: string) {
						const id = parseMarkdownPage(d.files.get(path) ?? "").pageId;
						return id ? { frontmatter: { "handwriting-page-id": id } } : null;
					},
				},
			},
			store, pageIds, pageIdWatchReady: false, resolvingDuplicates: new Set(), declaimTimers: new Map(),
			pdfStore: new PdfInkStore(), pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
			settings: { cameras: {} }, settingsTimer: null,
		});
		inlineInk.host!.readPageId = path => plugin.notePageId(path);
		inlineInk.host!.claimId = (path,id) => {
			return plugin.claimNotePageId(path,id);
		};
		const sources = replaceHostFor(plugin,lookups({[NOTE_ID]:[NOTE]}));
		const source = pictureCopy(d);
		const row = await sourceRow(d,sources,source);
		const original = new Map(files);
		const host = recoverHostFor(plugin,sources);
		const minted = vi.spyOn(host, "newPageId");
		const claim = vi.spyOn(plugin, "claimNotePageId");
		const append = d.appendBinary.bind(d);
		vi.spyOn(d, "appendBinary").mockImplementationOnce(async (file, data) => {
			await carry.wait();
			return append(file, data);
		});
		const recovery = recoverRow(row, host);
		expect(await Promise.race([carry.paused.then(() => true), recovery.then(() => false)])).toBe(true);
		const fresh = minted.mock.results[0]!.value as string;
		const path = created.path;
		expect(claim.mock.calls[0]![2]!.file).toBe(created);
		expect(await claim.mock.results[0]!.value).toMatchObject({ pageId: fresh, written: true, content: body(fresh) });
		await inlineInk.ensureLoaded(path);
		await inlineInk.record(path).loadInFlight;
		const competingClaim = kind.includes("claim");
		let operation: Promise<void> = Promise.resolve();
		try {
			if (competingClaim) {
				await inlineInk.ensureLoaded(other);
				await inlineInk.record(other).loadInFlight;
				inlineInk.commit(other, noteStroke("other-mark", 50));
				operation = inlineInk.record(other).claimInFlight!;
			} else {
				const related = kind === "same repair";
				const id = related ? fresh : unrelated;
				d.externalWrite(other, body(id));
				operation = plugin.resolveDuplicate(other, id, related ? path : owner);
			}
			expect(await Promise.race([pending.paused.then(() => true), operation.then(() => false)])).toBe(true);
			if (kind === "settled claim") {
				d.externalWrite(other, body("other-page"));
				pending.resume();
				await operation;
				await inlineInk.settle();
			}
			if (!competingClaim) {
				expect(plugin.resolvingDuplicates.has(competing)).toBe(true);
				expect(() => sources.checkNoteRestore!(fresh)).toThrow("shared");
			}
			carry.resume();
			const result = await recovery;
			const safe = kind === "settled claim" || kind === "unrelated repair";
			expect.soft(result.recovered).toBe(safe);
			expect.soft(opened).toEqual(safe ? [{ path, original: true }] : []);
			expect.soft(inlineInk.strokes(path).map(s => s.id)).toEqual(safe ? ["k1"] : []);
			expect.soft(d.files.get(path)).toBe(body(fresh));
			expect.soft(pageIds.owner(fresh)).toBe(path);
			if (competingClaim && !safe) {
				expect(inlineInk.record(other).pageId).toBeFalsy();
				expect(inlineInk.record(other).claimInFlight).not.toBeNull();
				expect(d.files.get(other)).toBe("");
				d.externalWrite(other, body(kind === "colliding claim" ? fresh : "other-page"));
			}
			pending.resume();
			await operation;
			await inlineInk.settle();
			await drain();
			expect(plugin.resolvingDuplicates.size).toBe(0);
			expect(await cold(d, NOTE_ID, source)).toEqual({ strokes: ["k1"], images: [IMG], served: [8, 9] });
			expect(d.files.get(source)).toBe(original.get(source));
			expect(d.files.get(LIVE)).toBe(original.get(LIVE));
			expect(bytes(files.get(F + "/" + fresh + "+pic.hwi"))).toEqual([8, 9]);
			if (competingClaim) {
				const actual = kind === "colliding claim" ? fresh : "other-page";
				expect(await claim.mock.results[1]!.value).toMatchObject({ written: false, pageId: actual });
				expect((await cold(d, actual)).strokes).toEqual(["other-mark"]);
			}
			if (safe) expect(await cold(d, fresh)).toEqual({ strokes: ["k1"], images: [IMG], served: [8, 9] });
			else expect((await cold(d, fresh)).strokes).toEqual(kind === "colliding claim" ? ["other-mark"] : []);
		} finally {
			pending.resume();
			carry.resume();
			await operation;
			await recovery;
			for (const p of [other, path, owner]) inlineInk.handleDelete(p);
		}
	});
});
