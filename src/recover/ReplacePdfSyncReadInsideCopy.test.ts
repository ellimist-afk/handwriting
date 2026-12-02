// Replace onto a closed, empty PDF whose file gets another device's stroke inside Replace's copy, read by a pane opened and closed there.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { PageStore } from "../persistence/PageStore";
import { PDF_COORD_SPACE, PdfInkStore } from "../pdf/PdfInkStore";
import { ListingAdapter, lookups, pageText, pdfIdOf, rowFor, runFind } from "../../test/recover/findHarness";
import { findInkLookups } from "./FindInkModal";
import { replaceRow } from "./ReplaceInk";
import { replaceHostFor } from "./ReplaceInkHost";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
const PDF = "Paper.pdf";
const BYTES = new TextEncoder().encode("%PDF-1.4\n" + "x".repeat(70000) + "\n%%EOF\n");

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

/** The plugin over a real page store and PDF store, with panes opened and closed the way the plugin does it. */
function session() {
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
	return { disk, store, pdfStore, plugin, open, close };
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


/** Replace on the PDF's own trash copy, with `during` run once the copy is taken. */
async function replaceWith(s: ReturnType<typeof session>, during: (id: string, live: string) => Promise<void>) {
	const id = await pdfIdOf(BYTES);
	const live = `${F}/${id}.json`;
	const src = `${T}/${id}-5000.json`;
	s.disk.externalWrite(src, pageText(id, ["r1"], { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: [PDF] }));
	const look = lookups({}, { [PDF]: BYTES });
	const row = rowFor(await runFind(s.disk, FOLDERS, look), src);
	expect(row, "precondition: the PDF's own trash copy, its PDF at its path").toMatchObject({ pdf: true, pageId: id, canPutBack: true });
	const preserve = s.store.preserve.bind(s.store);
	let copies = 0;
	vi.spyOn(s.store, "preserve").mockImplementation(async (pid: string) => {
		const kept = await preserve(pid);
		if (copies++ === 0) await during(id, live);
		return kept;
	});
	const result = await replaceRow(row, replaceHostFor(s.plugin, { ...look, pending: findInkLookups(s.plugin).pending }));
	await s.store.flush();
	return { result, copies };
}

describe("Replace onto a closed PDF whose file gets another device's stroke inside the copy, read by a pane opened and closed there", () => {
	it("the other device's stroke and the row's ink are each in a file once Replace ends", async () => {
		const s = session();
		let forgotten: () => void = () => {};
		const released = new Promise<void>((done) => (forgotten = done));
		const forget = s.pdfStore.forgetIfUnchanged.bind(s.pdfStore);
		vi.spyOn(s.pdfStore, "forgetIfUnchanged").mockImplementation((pid, generation) => {
			const out = forget(pid, generation);
			forgotten();
			return out;
		});
		const r = await replaceWith(s, async (id, live) => {
			// Once the copy is taken: another device's stroke lands in the file, then a pane opens it and closes, saving nothing.
			s.disk.externalWrite(live, pageText(id, ["sync"], { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: [PDF] }));
			const root = await s.open();
			s.close(root);
			await released;
		});
		expect(r.copies, "Replace made its copy").toBe(1);
		expect(filesHolding(s.disk, "sync"), `the other device's stroke is in a file (Replace: ${JSON.stringify(r.result)})`).not.toEqual([]);
		expect(filesHolding(s.disk, "r1"), "the row's ink is in a file").not.toEqual([]);
	});
});
