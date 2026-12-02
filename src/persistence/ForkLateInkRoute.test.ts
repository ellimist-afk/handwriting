// The write route Fix ink de-sync and Recover share: ink that reaches the page after its copy is not written over.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transformSync } from "esbuild";
import commandsSource from "../commands/RegisterCommands.ts?raw";
import HandwritingPlugin from "../main";
import { PageStore } from "./PageStore";
import { PDF_COORD_SPACE, PdfInkStore } from "../pdf/PdfInkStore";
import { InlineInkStore } from "../inline/InlineInkStore";
import { emptyPage, PageData, parsePage, serializePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { ListingAdapter, pageText, pdfIdOf, rowFor, runFind, stroke } from "../../test/recover/findHarness";
import { recoverRig, requireRecover } from "../../test/recover/recoverHarness";
import { applyForkDecision, forkHostFor, resetForks, scanForForks, type ForkHost } from "./ForkResolution";

const F = ".handwriting";
const T = `${F}/trash`;
const PDF = "Paper.pdf";
const BYTES = new TextEncoder().encode("%PDF-1.4\n" + "x".repeat(70000) + "\n%%EOF\n");
const NOTE = "note.md";
const NOTE_ID = "p1";
const NOT_FINISHED = "New note did not finish. Close and re-open the list to try again.";

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	resetForks();
});
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	resetForks();
});

/** The fork host the resolve-ink-fork command builds, sliced out of RegisterCommands.ts and run with `self` for the plugin. */
function pluginHost(self: unknown, ink: InlineInkStore): ForkHost {
	const from = "const host: ForkHost = forkHostFor({";
	const to = "// Every folder a page can be served from";
	const source = commandsSource.replace(/\r\n/g, "\n");
	expect(source.split(from), "the fork host is built once in RegisterCommands.ts").toHaveLength(2);
	const at = source.indexOf(from);
	const end = source.indexOf(to, at);
	expect(end, "the fork host's sources end where the folder scan starts").toBeGreaterThan(at);
	const js = transformSync(`${source.slice(at, end)}\nreturn host;`, { loader: "ts" }).code;
	return new Function("self", "forkHostFor", "inlineInk", "inkExternallyReloaded", "slidesDeckHolds", js.replace(/\bthis\b/g, "self"))(
		self,
		forkHostFor,
		ink,
		() => {},
		() => false,
	) as ForkHost;
}

/** Every file on the disk whose page holds a stroke with this id. */
function filesHolding(d: ListingAdapter, strokeId: string): string[] {
	const out: string[] = [];
	for (const [path, text] of d.files) {
		try {
			const raw = JSON.parse(text) as { strokes?: { id?: unknown }[] };
			if (raw?.strokes?.some((s) => s.id === strokeId)) out.push(path);
		} catch {
			// Not a page file.
		}
	}
	return out.sort();
}

/** The plugin over a real page store and PDF store, with one pane open on the PDF. */
function pdfSession() {
	const disk = new ListingAdapter();
	disk.dirs.add(F);
	disk.dirs.add(T);
	const store = new PageStore({ vault: { adapter: disk } });
	const pdfStore = new PdfInkStore();
	pdfStore.attachHost({
		load: (id, options) => store.load(id, options),
		schedule: (id, data) => store.schedule(id, data),
		notice: () => {},
		prepareExternalAdoption: (id, outgoing) => store.prepareExternalAdoption(id, outgoing, "pdf"),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
	});
	const leaves: { view: { file: { path: string }; containerEl: HTMLElement } }[] = [];
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: {
			workspace: { getLeavesOfType: (type: string) => (type === "pdf" ? leaves : []) },
			vault: {
				adapter: disk,
				readBinary: async (file: { path: string }) => (file.path === PDF ? BYTES.slice().buffer : null),
				getFileByPath: (path: string) => (path === PDF ? { path, extension: "pdf" } : null),
			},
			loadLocalStorage: () => null,
		},
		store, pdfStore, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
		pdfCalibration: false, settings: { inkPdfColorMode: "auto", partDoneFollows: {} },
		pageIdWatchReady: false, pendingRecycle: new Set(), declaimTimers: new Map(), pageIds: { idsOf: () => [], owner: () => undefined },
	});
	plugin.notePathFor = () => null;
	plugin.installId = () => "this-device";
	plugin.activeInkSurface = () => {
		const controller = [...plugin.pdfInk.values()][0];
		return controller ? ({ kind: "pdf", controller } as never) : null;
	};
	async function open(): Promise<HTMLElement> {
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller = { refresh() {}, refreshStrip() {}, forgetHistory() {}, idle: true };
		const leaf = { view: { file: { path: PDF }, containerEl: root } };
		leaves.push(leaf);
		plugin.pdfFiles.set(root, PDF);
		plugin.pdfInk.set(root, controller as never);
		await (plugin as unknown as { resolvePdfId(leaf: unknown, root: HTMLElement, controller: unknown): Promise<void> }).resolvePdfId(leaf, root, controller);
		await pdfStore.settle();
		return root;
	}
	return { disk, store, pdfStore, plugin, open, host: pluginHost(plugin, new InlineInkStore()) };
}

/** A note stroke: no PDF page number. */
function noteStroke(id: string, x = 10): InkStroke {
	const s = stroke(id, x);
	delete s.page;
	return s;
}

/** A note page of the id with one stroke per name. */
function notePage(names: string[]): string {
	const p: PageData = emptyPage(NOTE_ID);
	p.surface = "inline";
	p.strokes = names.map((n, i) => noteStroke(n, 10 + 5 * i));
	return serializePage(p);
}

/** One open note over a real page store and inline ink store, with the plugin's fork host. */
function noteSession() {
	const disk = new ListingAdapter();
	disk.dirs.add(F);
	disk.dirs.add(T);
	const store = new PageStore({ vault: { adapter: disk } });
	const ink = new InlineInkStore();
	ink.attachHost({
		readPageId: (p: string) => (p === NOTE ? NOTE_ID : null),
		claimId: async (_p: string, proposed: string) => ({ pageId: proposed }),
		loadSidecar: (id: string) => store.load(id),
		scheduleSidecar: (id: string, p: PageData) => store.schedule(id, p),
		scheduleSidecarNow: (id: string, p: PageData) => store.saveNow(id, p),
		prepareExternalAdoption: (id: string, outgoing: PageData) => store.prepareExternalAdoption(id, outgoing),
		acceptExternalAdoption: (prepared: never) => store.acceptExternalAdoption(prepared),
		notify: () => {},
	} as never);
	const self = {
		app: { vault: { adapter: disk, getFileByPath: () => null } },
		store,
		installId: () => "this-device",
		notePathFor: (pageId: string) => (pageId === NOTE_ID ? NOTE : null),
		pdfStore: new PdfInkStore(),
		pdfInk: new Map(),
		pdfIds: new Map(),
	};
	return { disk, store, ink, host: pluginHost(self, ink) };
}

/** Saves and timers run to their end. */
async function drain(): Promise<void> {
	await vi.advanceTimersByTimeAsync(800);
	for (let i = 0; i < 60; i++) await vi.advanceTimersByTimeAsync(0);
}

/** Recover's rig with the plugin's store counting saves, as Recover's host passes the plugin's page store. */
function recoverOnPluginStore(d: ListingAdapter, id: string) {
	const r = recoverRig(d, F, () => 9000, { notes: { X: ["A.md"] }, ids: [id] });
	Object.assign(r.host.store, { scheduled: r.store.scheduled });
	return r;
}

/** A note holding new ink, and a trash copy of the ink it lost. */
function lostInk(): { d: ListingAdapter; src: string } {
	const d = new ListingAdapter();
	d.dirs.add(F);
	d.dirs.add(T);
	const src = `${T}/X-5000.json`;
	d.externalWrite("A.md", "---\nhandwriting-page-id: X\n---\nnew words\n");
	d.externalWrite(`${F}/X.json`, pageText("X", ["new1"]));
	d.externalWrite(src, pageText("X", ["a", "b"]));
	return { d, src };
}

describe("Fix ink de-sync restoring a kept copy, ink reaching the page after the window's copy", () => {
	it("note open: another device's save lands in its file inside the copy and is read into the note: refused, the pair listed, its ink and the copy's each in a file", async () => {
		const s = noteSession();
		const live = `${F}/${NOTE_ID}.json`;
		const copy = `${F}/${NOTE_ID}.conflict-1701.json`;
		s.disk.externalWrite(live, notePage(["l1"]));
		s.disk.externalWrite(copy, notePage(["k1"]));
		await s.ink.ensureLoaded(NOTE);
		const rec = (await scanForForks(s.host, F)).find((r) => r.incomingPath === copy);
		expect(rec, "precondition: the window lists the kept copy").toMatchObject({ pageId: NOTE_ID, outgoingPath: live, kept: true });
		const preserve = s.store.preserve.bind(s.store);
		let copies = 0;
		let shownAfterRead: string[] = [];
		let askedOverRead: number[] = [];
		vi.spyOn(s.store, "preserve").mockImplementation(async (pid: string) => {
			const kept = await preserve(pid);
			if (copies++ === 0) {
				// Once the copy is taken: the other device's save lands, and the live-reload read takes it into the open note.
				const before = s.store.scheduled.get(NOTE_ID) ?? 0;
				s.disk.externalWrite(live, notePage(["l1", "ext"]));
				await s.ink.reloadExternal(NOTE);
				shownAfterRead = s.ink.strokes(NOTE).map((x) => x.id);
				askedOverRead = [before, s.store.scheduled.get(NOTE_ID) ?? 0];
			}
			return kept;
		});
		const out = await applyForkDecision(s.host, rec!, "take-theirs");
		await drain();
		await s.store.flush();
		expect(copies, "the window made its copy").toBe(1);
		expect(shownAfterRead, "precondition: the open note took the other device's stroke").toEqual(["l1", "ext"]);
		expect(askedOverRead[1], "precondition: the read asked no save").toBe(askedOverRead[0]);
		expect(out, "refused, nothing written, the pair still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(filesHolding(s.disk, "ext"), "the other device's stroke is in a file").not.toEqual([]);
		expect(filesHolding(s.disk, "k1"), "the copy's ink is in a file").not.toEqual([]);
	});

	it("PDF open: a stroke drawn inside the copy on a pane that stays open: refused, the pair listed, the stroke and the copy's ink each in a file", async () => {
		const s = pdfSession();
		const id = await pdfIdOf(BYTES);
		const live = `${F}/${id}.json`;
		const copy = `${F}/${id}.conflict-1701.json`;
		const claim = { surface: "pdf" as const, coordSpace: PDF_COORD_SPACE, pdfPaths: [PDF] };
		s.disk.externalWrite(live, pageText(id, ["l1"], claim));
		s.disk.externalWrite(copy, pageText(id, ["k1"], claim));
		const root = await s.open();
		expect(s.plugin.pdfIds.get(root), "precondition: the pane files ink under the PDF's id").toBe(id);
		const rec = (await scanForForks(s.host, F)).find((r) => r.incomingPath === copy);
		expect(rec, "precondition: the window lists the kept copy").toMatchObject({ pageId: id, outgoingPath: live, kept: true });
		const preserve = s.store.preserve.bind(s.store);
		let copies = 0;
		vi.spyOn(s.store, "preserve").mockImplementation(async (pid: string) => {
			const kept = await preserve(pid);
			// Once the copy is taken: a stroke on the open pane.
			if (copies++ === 0) s.pdfStore.commit(id, stroke("drawn", 40));
			return kept;
		});
		const out = await applyForkDecision(s.host, rec!, "take-theirs");
		await drain();
		await s.store.flush();
		expect(copies, "the window made its copy").toBe(1);
		expect(out, "refused, nothing written, the pair still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(s.pdfStore.strokes(id).map((x) => x.id), "the pane still shows the stroke drawn").toContain("drawn");
		expect(filesHolding(s.disk, "drawn"), "the stroke drawn is in a file").not.toEqual([]);
		expect(filesHolding(s.disk, "k1"), "the copy's ink is in a file").not.toEqual([]);
	});

	it("a store that counts saves but cannot name the page's file: the write is refused before anything is written", async () => {
		const disk = new ListingAdapter();
		disk.dirs.add(F);
		disk.dirs.add(T);
		const live = `${F}/${NOTE_ID}.json`;
		disk.externalWrite(live, notePage(["l1"]));
		const before = disk.files.get(live);
		const store = new PageStore({ vault: { adapter: disk } });
		await store.load(NOTE_ID);
		const saveNow = vi.fn((id: string, data: PageData) => store.saveNow(id, data));
		const host = forkHostFor({ adapter: disk, store: { saveNow, preserve: (id) => store.preserve(id), scheduled: store.scheduled } });
		const page = parsePage(notePage(["k1"]), NOTE_ID).data;
		await expect(host.restore!(NOTE_ID, page), "refused").rejects.toThrow();
		await drain();
		expect(saveNow, "nothing written").not.toHaveBeenCalled();
		expect(disk.files.get(live), "the live page byte-same").toBe(before);
		expect(filesHolding(disk, "k1"), "the page given is in no file").toEqual([]);
	});

	it("a store that does not count saves, from a caller that does not say it asks itself: the write is refused before anything is written", async () => {
		const disk = new ListingAdapter();
		disk.dirs.add(F);
		disk.dirs.add(T);
		const live = `${F}/${NOTE_ID}.json`;
		disk.externalWrite(live, notePage(["l1"]));
		const before = disk.files.get(live);
		const store = new PageStore({ vault: { adapter: disk } });
		await store.load(NOTE_ID);
		const saveNow = vi.fn((id: string, data: PageData) => store.saveNow(id, data));
		const host = forkHostFor({ adapter: disk, store: { saveNow, preserve: (id) => store.preserve(id), resolvePath: (id) => store.resolvePath(id) } });
		const page = parsePage(notePage(["k1"]), NOTE_ID).data;
		await expect(host.restore!(NOTE_ID, page), "refused").rejects.toThrow();
		await drain();
		expect(saveNow, "nothing written").not.toHaveBeenCalled();
		expect(disk.files.get(live), "the live page byte-same").toBe(before);
		expect(filesHolding(disk, "l1"), "no copy made").toEqual([live]);
		expect(filesHolding(disk, "k1"), "the page given is in no file").toEqual([]);
	});

	it("note opening inside the copy: a stroke drawn while its file is still read: refused, the pair listed, the stroke and the copy's ink each in a file", async () => {
		const s = noteSession();
		const live = `${F}/${NOTE_ID}.json`;
		const copy = `${F}/${NOTE_ID}.conflict-1701.json`;
		s.disk.externalWrite(live, notePage(["l1"]));
		s.disk.externalWrite(copy, notePage(["k1"]));
		const rec = (await scanForForks(s.host, F)).find((r) => r.incomingPath === copy);
		expect(rec, "precondition: the window lists the kept copy").toMatchObject({ pageId: NOTE_ID, outgoingPath: live, kept: true });
		const load = s.store.load.bind(s.store);
		let holdNext = false;
		let readDone: () => void = () => {};
		const held = new Promise<void>((done) => (readDone = done));
		vi.spyOn(s.store, "load").mockImplementation(async (...args: Parameters<PageStore["load"]>) => {
			const hold = holdNext;
			holdNext = false;
			const page = await load(...args);
			if (hold) await held;
			return page;
		});
		const preserve = s.store.preserve.bind(s.store);
		let copies = 0;
		let loading: Promise<unknown> = Promise.resolve();
		let shownInRead: string[] = [];
		let askedInRead: number[] = [];
		vi.spyOn(s.store, "preserve").mockImplementation(async (pid: string) => {
			const kept = await preserve(pid);
			if (copies++ === 0) {
				// Once the copy is taken: the note opens, and a stroke is drawn on it while its file is still read.
				const before = s.store.scheduled.get(NOTE_ID) ?? 0;
				holdNext = true;
				loading = s.ink.ensureLoaded(NOTE);
				s.ink.commit(NOTE, noteStroke("drawn", 40));
				shownInRead = s.ink.strokes(NOTE).map((x) => x.id);
				askedInRead = [before, s.store.scheduled.get(NOTE_ID) ?? 0];
			}
			return kept;
		});
		const out = await applyForkDecision(s.host, rec!, "take-theirs");
		readDone();
		await loading;
		await drain();
		await s.store.flush();
		expect(copies, "the window made its copy").toBe(1);
		expect(shownInRead, "precondition: the opening note took the stroke").toEqual(["drawn"]);
		expect(askedInRead[1], "precondition: the stroke asked no save while the file is read").toBe(askedInRead[0]);
		expect(out, "refused, nothing written, the pair still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(filesHolding(s.disk, "drawn"), "the stroke drawn is in a file").not.toEqual([]);
		expect(filesHolding(s.disk, "k1"), "the copy's ink is in a file").not.toEqual([]);
	});
});

describe("Recover through the same route, on the plugin's page store", () => {
	it("a save asked of the new page inside its copy: not recovered, and the ink asked is in a file", async () => {
		const mod = await requireRecover();
		const { d, src } = lostInk();
		const r = recoverOnPluginStore(d, "page-rc");
		const row = rowFor(await runFind(r.disk, [F, "handwriting"], r.host.lookups), src);
		expect(row, "precondition: a note row the list can put back").toMatchObject({ kind: "trash", canPutBack: true });
		const srcBytes = d.files.get(src);
		const preserve = r.store.preserve.bind(r.store);
		let copies = 0;
		vi.spyOn(r.store, "preserve").mockImplementation(async (pid: string) => {
			const kept = await preserve(pid);
			// Once the copy is taken: a stroke on the new note, handed to the store.
			if (copies++ === 0) r.store.schedule(pid, parsePage(pageText(pid, ["drawn"]), pid).data);
			return kept;
		});
		const result = await mod.recoverRow(row, r.host);
		await drain();
		await r.store.flush();
		expect(copies, "Recover made its copy").toBe(1);
		expect(result, "not recovered, with Recover's own line").toEqual({ recovered: false, reason: NOT_FINISHED });
		expect(filesHolding(d, "drawn"), "the stroke asked is in a file").toEqual([await r.store.resolvePath("page-rc")]);
		expect(d.files.get(src), "the row's file byte-same").toBe(srcBytes);
	});

	it("the control: nothing reaches the new page: recovered, the row's strokes under the new id", async () => {
		const mod = await requireRecover();
		const { d, src } = lostInk();
		const r = recoverOnPluginStore(d, "page-ok");
		const row = rowFor(await runFind(r.disk, [F, "handwriting"], r.host.lookups), src);
		const result = await mod.recoverRow(row, r.host);
		await drain();
		await r.store.flush();
		expect(result, "recovered").toMatchObject({ recovered: true, pageId: "page-ok" });
		expect(filesHolding(d, "a"), "the row's strokes under the new id, and in the row's file").toEqual([await r.store.resolvePath("page-ok"), src].sort());
	});
});
