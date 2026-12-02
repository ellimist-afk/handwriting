// Replace onto an open PDF through the plugin's own host, with the pane's real controller: a gesture held on the pane
// refuses it, and an Undo pressed after it does not bring the replaced page's ink back.
//
// The rig is PdfChangedOnDiskHeldUndo.test.ts's second pane (production identity, PDF store, PageStore and
// syncPdfControllers, mount stubbed) over the list's listing disk, so the row is the one the list gives.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { PageStore } from "../persistence/PageStore";
import { PDF_COORD_SPACE, PdfInkStore } from "../pdf/PdfInkStore";
import { PdfInkController } from "../pdf/PdfInkController";
import type { InkStroke } from "../ink/Stroke";
import type { InkOp } from "../inline/InkHistory";
import { ListingAdapter, lookups, pageText, pdfIdOf, rowFor, runFind, snapshot, stroke, type FoundRow } from "../../test/recover/findHarness";
import { replaceRow } from "./ReplaceInk";
import { replaceHostFor } from "./ReplaceInkHost";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
const PDF = "Paper.pdf";
const BYTES = new TextEncoder().encode("%PDF-1.4\n" + "x".repeat(70000) + "\n%%EOF\n");
const BUSY = "Ink is still being drawn. Try again in a few seconds.";

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.spyOn(PdfInkController.prototype, "mount").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const ids = (strokes: readonly InkStroke[]): string[] => strokes.map((s) => s.id);
const draw = (path: string, ...strokes: InkStroke[]): InkOp => ({ type: "add", path, strokes });
const erase = (path: string, all: readonly InkStroke[], cut: InkStroke, pieces: InkStroke[]): InkOp => {
	const at = all.findIndex((s) => s.id === cut.id);
	return { type: "replace", path, removed: [cut], removedAt: [at], inserted: pieces, insertedAt: pieces.map((_, i) => at + i) };
};
const X = stroke("whole", 10);
const P1 = stroke("piece-1", 40);
const P2 = stroke("piece-2", 70);
/** Each way one step takes a whole stroke off the page. */
const TAKES: Record<string, (path: string, all: readonly InkStroke[]) => InkOp> = {
	"a whole-stroke erase": (path, all) => erase(path, all, X, []),
	"a lasso delete": (path, all) => ({ type: "remove", path, strokes: [X], indices: [all.findIndex((s) => s.id === X.id)] }),
};

/** The plugin with one pane on the PDF, opened the way the plugin opens one, and the pane's pen. */
async function session() {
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
	const win = { devicePixelRatio: 1, setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {} };
	const root = { isConnected: true, ownerDocument: { defaultView: win } } as unknown as HTMLElement;
	const leaves = [{ view: { file: { path: PDF }, containerEl: root } }];
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: {
			workspace: { getLeavesOfType: (type: string) => (type === "pdf" ? leaves : []) },
			vault: {
				adapter: disk,
				readBinary: async (file: { path: string }) => (file.path === PDF ? BYTES.slice().buffer : null),
				getFileByPath: (path: string) => (path === PDF ? { path, extension: "pdf" } : null),
			},
		},
		store, pdfStore, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
		pdfCalibration: false, settings: { inkPdfColorMode: "auto" },
	});
	const resolutions: Promise<void>[] = [];
	const resolve = plugin.resolvePdfId.bind(plugin);
	plugin.resolvePdfId = (...args) => {
		const done = resolve(...args);
		resolutions.push(done);
		return done;
	};
	plugin.syncPdfControllers();
	expect(resolutions, "syncPdfControllers identified the pane").toHaveLength(1);
	await resolutions[0];
	const controller = plugin.pdfInk.get(root);
	if (controller === undefined) throw new Error("no controller on the pane");
	expect(controller, "a real controller").toBeInstanceOf(PdfInkController);
	const id = plugin.pdfIds.get(root) ?? "";
	expect(id, "the pane files ink under the id the list gives this PDF").toBe(await pdfIdOf(BYTES));
	plugin.activeInkSurface = () => ({ kind: "pdf", controller });
	plugin.notePathFor = () => null;
	// The pen held on the glass: a stroke, an erase or a lasso is live. Only `idle` is read for it here.
	let held = false;
	Object.defineProperty(controller, "idle", { configurable: true, get: () => !held });
	const pen = controller as unknown as { emit(op: InkOp): boolean; historyStep(redo: boolean): boolean };
	return {
		disk,
		store,
		pdfStore,
		plugin,
		id,
		emit: (op: InkOp) => expect(pen.emit(op), "the gesture was applied").toBe(true),
		down: (h: boolean) => void (held = h),
		undo: () => pen.historyStep(false),
	};
}

type Session = Awaited<ReturnType<typeof session>>;

/** A trash copy of the PDF's own ink, as the list gives its row, and the list's lookups. */
async function trashRow(s: Session, names: string[]): Promise<{ row: FoundRow; look: ReturnType<typeof lookups> }> {
	const src = `${T}/${s.id}-5000.json`;
	s.disk.externalWrite(src, pageText(s.id, names, { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: [PDF] }));
	const look = lookups({}, { [PDF]: BYTES });
	const row = rowFor(await runFind(s.disk, FOLDERS, look), src);
	expect(row, "precondition: the PDF's own ink, with its PDF at its path").toMatchObject({ pdf: true, pageId: s.id, canPutBack: true });
	return { row, look };
}

/** The stroke ids in the PDF's live ink file. */
function fileStrokes(s: Session): string[] {
	const text = s.disk.files.get(`${F}/${s.id}.json`);
	expect(text, "the PDF's ink file").toBeDefined();
	return ((JSON.parse(text ?? "{}") as { strokes?: { id: string }[] }).strokes ?? []).map((x) => x.id);
}

describe("Replace onto an open PDF, through the plugin's host", () => {
	it("a gesture held on the PDF's pane at the click is refused with the line and nothing is written; once it ends the next press replaces", async () => {
		const s = await session();
		s.emit(draw(s.id, X));
		s.emit(erase(s.id, s.pdfStore.strokes(s.id), X, []));
		await s.store.flush();
		const { row, look } = await trashRow(s, ["r1"]);
		const host = replaceHostFor(s.plugin, look);
		const before = snapshot(s.disk);
		const logAt = s.disk.log.length;
		s.down(true);
		expect(await replaceRow(row, host)).toEqual({ replaced: false, reason: BUSY });
		expect(s.disk.log.slice(logAt), "nothing written, renamed or deleted").toEqual([]);
		expect(snapshot(s.disk), "the disk is as it was").toEqual(before);
		expect(ids(s.pdfStore.strokes(s.id)), "the pane's ink, as it was").toEqual([]);
		s.down(false);
		expect(await replaceRow(row, host), "control: the gesture ended").toMatchObject({ replaced: true, pageId: s.id });
		expect(ids(s.pdfStore.strokes(s.id))).toEqual(["r1"]);
	});

	it("a gesture held on another PDF's pane does not refuse Replace onto this PDF", async () => {
		const s = await session();
		s.emit(draw(s.id, X));
		s.emit(erase(s.id, s.pdfStore.strokes(s.id), X, []));
		await s.store.flush();
		const { row, look } = await trashRow(s, ["r1"]);
		// A second pane, on another PDF's ink, with its pen held on the glass.
		const other = { isConnected: true } as unknown as HTMLElement;
		s.plugin.pdfInk.set(other, { idle: false } as unknown as PdfInkController);
		s.plugin.pdfIds.set(other, "another-pdf-ink");
		expect(await replaceRow(row, replaceHostFor(s.plugin, look))).toMatchObject({ replaced: true, pageId: s.id });
		expect(ids(s.pdfStore.strokes(s.id)), "this PDF's pane shows the page Replace wrote").toEqual(["r1"]);
	});

	it("an erase on the open PDF, then Replace onto it, then Undo: the page stays as Replace wrote it, in the pane and in its file", async () => {
		const s = await session();
		s.emit(draw(s.id, X));
		s.emit(erase(s.id, s.pdfStore.strokes(s.id), X, [P1, P2]));
		await s.store.flush();
		expect(fileStrokes(s), "precondition: the erase cut the stroke in two").toEqual(["piece-1", "piece-2"]);
		s.emit(erase(s.id, s.pdfStore.strokes(s.id), P1, []));
		s.emit(erase(s.id, s.pdfStore.strokes(s.id), P2, []));
		await s.store.flush();
		expect(fileStrokes(s), "precondition: the cut pieces were erased before Replace").toEqual([]);
		const { row, look } = await trashRow(s, ["r1", "r2"]);
		expect(await replaceRow(row, replaceHostFor(s.plugin, look))).toMatchObject({ replaced: true, pageId: s.id });
		expect(ids(s.pdfStore.strokes(s.id)), "precondition: the pane shows the page Replace wrote").toEqual(["r1", "r2"]);
		s.undo();
		await s.store.flush();
		expect(ids(s.pdfStore.strokes(s.id)), "the pane after Undo").toEqual(["r1", "r2"]);
		expect(fileStrokes(s), "the file after Undo").toEqual(["r1", "r2"]);
	});

	for (const [name, take] of Object.entries(TAKES)) {
		it(`${name} on the open PDF, then Replace onto it, then Undo: the stroke taken does not come back, in the pane or in its file`, async () => {
			// Control, with no Replace: this Undo is live and brings the stroke back.
			const c = await session();
			c.emit(draw(c.id, X));
			c.emit(take(c.id, c.pdfStore.strokes(c.id)));
			expect(ids(c.pdfStore.strokes(c.id)), "control: the stroke is gone").toEqual([]);
			c.undo();
			await c.store.flush();
			expect(fileStrokes(c), "control: with no Replace, Undo brings the stroke back").toEqual(["whole"]);

			const s = await session();
			s.emit(draw(s.id, X));
			s.emit(take(s.id, s.pdfStore.strokes(s.id)));
			await s.store.flush();
			expect(ids(s.pdfStore.strokes(s.id)), "precondition: the stroke is gone").toEqual([]);
			const { row, look } = await trashRow(s, ["r1", "r2"]);
			expect(await replaceRow(row, replaceHostFor(s.plugin, look))).toMatchObject({ replaced: true, pageId: s.id });
			expect(ids(s.pdfStore.strokes(s.id)), "precondition: the pane shows the page Replace wrote").toEqual(["r1", "r2"]);
			s.undo();
			await s.store.flush();
			expect(ids(s.pdfStore.strokes(s.id)), "the pane after Undo").toEqual(["r1", "r2"]);
			expect(fileStrokes(s), "the file after Undo").toEqual(["r1", "r2"]);
		});
	}
});
