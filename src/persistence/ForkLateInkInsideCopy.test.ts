// Fix ink de-sync restoring a kept copy while a stroke is drawn inside its copy: on a PDF closed then, and on an open note.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transformSync } from "esbuild";
import commandsSource from "../commands/RegisterCommands.ts?raw";
import HandwritingPlugin from "../main";
import { PageStore } from "./PageStore";
import { PDF_COORD_SPACE, PdfInkStore } from "../pdf/PdfInkStore";
import { InlineInkStore } from "../inline/InlineInkStore";
import { emptyPage, PageData, serializePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { ListingAdapter, pageText, pdfIdOf, stroke } from "../../test/recover/findHarness";
import { applyForkDecision, forkHostFor, resetForks, scanForForks, type ForkHost } from "./ForkResolution";

const F = ".handwriting";
const T = `${F}/trash`;
const PDF = "Paper.pdf";
const BYTES = new TextEncoder().encode("%PDF-1.4\n" + "x".repeat(70000) + "\n%%EOF\n");
const NOTE = "note.md";
const NOTE_ID = "p1";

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

/** The plugin over a real page store and PDF store, with panes opened and closed the way the plugin does it. */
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
	/** Close a pane the way syncPdfControllers does: drop its maps, then release its id. */
	function close(root: HTMLElement): void {
		leaves.splice(leaves.findIndex((l) => l.view.containerEl === root), 1);
		const was = plugin.pdfIds.get(root);
		plugin.pdfInk.delete(root);
		plugin.pdfIds.delete(root);
		plugin.pdfFiles.delete(root);
		if (was) plugin.releasePdfId(was);
	}
	return { disk, store, pdfStore, plugin, open, close, host: pluginHost(plugin, new InlineInkStore()) };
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

describe("Fix ink de-sync restoring a kept copy, a stroke drawn inside the window's copy", () => {
	it("PDF closed inside the copy: the stroke drawn and the restored copy's ink are each in a file once the decision ends", async () => {
		const s = pdfSession();
		const id = await pdfIdOf(BYTES);
		const live = `${F}/${id}.json`;
		const copy = `${F}/${id}.conflict-1701.json`;
		const claim = { surface: "pdf" as const, coordSpace: PDF_COORD_SPACE, pdfPaths: [PDF] };
		s.disk.externalWrite(live, pageText(id, ["l1"], claim));
		s.disk.externalWrite(copy, pageText(id, ["k1"], claim));
		const root = await s.open();
		expect(s.plugin.pdfIds.get(root), "precondition: the pane files ink under the PDF's id").toBe(id);
		expect(s.pdfStore.strokes(id).map((x) => x.id), "precondition: the pane shows the live page").toEqual(["l1"]);
		const rec = (await scanForForks(s.host, F)).find((r) => r.incomingPath === copy);
		expect(rec, "precondition: the window lists the kept copy").toMatchObject({ pageId: id, outgoingPath: live, kept: true });
		let forgotten: () => void = () => {};
		const released = new Promise<void>((done) => (forgotten = done));
		const forget = s.pdfStore.forgetIfUnchanged.bind(s.pdfStore);
		vi.spyOn(s.pdfStore, "forgetIfUnchanged").mockImplementation((pid, generation) => {
			const out = forget(pid, generation);
			forgotten();
			return out;
		});
		const preserve = s.store.preserve.bind(s.store);
		let copies = 0;
		let savedByClose: string[] = [];
		vi.spyOn(s.store, "preserve").mockImplementation(async (pid: string) => {
			const kept = await preserve(pid);
			if (copies++ === 0) {
				// Once the copy is taken: a stroke, then the pane closes and its record is let go once the stroke is saved.
				s.pdfStore.commit(id, stroke("drawn", 40));
				s.close(root);
				await released;
				savedByClose = filesHolding(s.disk, "drawn");
			}
			return kept;
		});
		const out = await applyForkDecision(s.host, rec!, "take-theirs");
		await s.store.flush();
		expect(copies, "the window made its copy").toBe(1);
		expect(savedByClose, "precondition: the close saved the stroke").toEqual([live]);
		expect.soft(filesHolding(s.disk, "drawn"), `the stroke drawn is in a file (decision: ${JSON.stringify(out)})`).not.toEqual([]);
		expect.soft(filesHolding(s.disk, "k1"), "the restored copy's ink is in a file").not.toEqual([]);
	});

	it("PDF stroke saved before the window's copy: the stroke and the restored copy's ink are each in a file once the decision ends", async () => {
		const s = pdfSession();
		const id = await pdfIdOf(BYTES);
		const live = `${F}/${id}.json`;
		const copy = `${F}/${id}.conflict-1701.json`;
		const claim = { surface: "pdf" as const, coordSpace: PDF_COORD_SPACE, pdfPaths: [PDF] };
		s.disk.externalWrite(live, pageText(id, ["l1"], claim));
		s.disk.externalWrite(copy, pageText(id, ["k1"], claim));
		const root = await s.open();
		let forgotten: () => void = () => {};
		const released = new Promise<void>((done) => (forgotten = done));
		const forget = s.pdfStore.forgetIfUnchanged.bind(s.pdfStore);
		vi.spyOn(s.pdfStore, "forgetIfUnchanged").mockImplementation((pid, generation) => {
			const out = forget(pid, generation);
			forgotten();
			return out;
		});
		s.pdfStore.commit(id, stroke("drawn", 40));
		s.close(root);
		await released;
		expect(filesHolding(s.disk, "drawn"), "control precondition: the close saved the stroke").toEqual([live]);
		const rec = (await scanForForks(s.host, F)).find((r) => r.incomingPath === copy);
		const out = await applyForkDecision(s.host, rec!, "take-theirs");
		await s.store.flush();
		expect.soft(filesHolding(s.disk, "drawn"), "control: the stroke saved before the copy is in a file").not.toEqual([]);
		expect.soft(filesHolding(s.disk, "k1"), "control: the restored copy's ink is in a file").not.toEqual([]);
	});

	it("note open inside the copy: the stroke drawn and the restored copy's ink are each in a file once the decision ends", async () => {
		const s = noteSession();
		const live = `${F}/${NOTE_ID}.json`;
		const copy = `${F}/${NOTE_ID}.conflict-1701.json`;
		s.disk.externalWrite(live, notePage(["l1"]));
		s.disk.externalWrite(copy, notePage(["k1"]));
		await s.ink.ensureLoaded(NOTE);
		expect(s.ink.strokes(NOTE).map((x) => x.id), "precondition: the open note shows the live page").toEqual(["l1"]);
		const rec = (await scanForForks(s.host, F)).find((r) => r.incomingPath === copy);
		expect(rec, "precondition: the window lists the kept copy").toMatchObject({ pageId: NOTE_ID, outgoingPath: live, kept: true });
		const preserve = s.store.preserve.bind(s.store);
		let copies = 0;
		let shownAfterStroke: string[] = [];
		vi.spyOn(s.store, "preserve").mockImplementation(async (pid: string) => {
			const kept = await preserve(pid);
			if (copies++ === 0) {
				// Once the copy is taken: a stroke on the note, which stays open.
				s.ink.commit(NOTE, noteStroke("drawn", 40));
				shownAfterStroke = s.ink.strokes(NOTE).map((x) => x.id);
			}
			return kept;
		});
		const out = await applyForkDecision(s.host, rec!, "take-theirs");
		await drain();
		await s.store.flush();
		expect(copies, "the window made its copy").toBe(1);
		expect(shownAfterStroke, "precondition: the open note took the stroke").toEqual(["l1", "drawn"]);
		expect.soft(filesHolding(s.disk, "drawn"), `the stroke drawn is in a file (decision: ${JSON.stringify(out)})`).not.toEqual([]);
		expect.soft(filesHolding(s.disk, "k1"), "the restored copy's ink is in a file").not.toEqual([]);
	});
});
