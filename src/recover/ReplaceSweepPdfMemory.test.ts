// Replace onto an open PDF whose strokes are on screen but in no ink file: refused with the PDF has-ink line.
//
// The rig is ReplaceInkPdfPane.test.ts's: the plugin's own host over a real PDF store, page store and pane controller.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { PageStore } from "../persistence/PageStore";
import { PDF_COORD_SPACE, PdfInkStore } from "../pdf/PdfInkStore";
import { PdfInkController } from "../pdf/PdfInkController";
import type { InkStroke } from "../ink/Stroke";
import type { InkOp } from "../inline/InkHistory";
import { ListingAdapter, lookups, pageText, pdfIdOf, rowFor, runFind, stroke, type FoundRow } from "../../test/recover/findHarness";
import { replaceRow } from "./ReplaceInk";
import { replaceHostFor } from "./ReplaceInkHost";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
const PDF = "Paper.pdf";
const BYTES = new TextEncoder().encode("%PDF-1.4\n" + "x".repeat(70000) + "\n%%EOF\n");
const PDF_HAS_INK = "This PDF already has ink. Handwriting can't overwrite your ink.";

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
const erase = (path: string, all: readonly InkStroke[], cut: InkStroke): InkOp => {
	const at = all.findIndex((s) => s.id === cut.id);
	return { type: "replace", path, removed: [cut], removedAt: [at], inserted: [], insertedAt: [] };
};
const X = stroke("whole", 10);
const LATE = stroke("late", 90);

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
	const id = plugin.pdfIds.get(root) ?? "";
	expect(id, "the pane files ink under the id the list gives this PDF").toBe(await pdfIdOf(BYTES));
	plugin.activeInkSurface = () => ({ kind: "pdf", controller });
	plugin.notePathFor = () => null;
	Object.defineProperty(controller, "idle", { configurable: true, get: () => true });
	const pen = controller as unknown as { emit(op: InkOp): boolean };
	return {
		disk,
		store,
		pdfStore,
		plugin,
		id,
		live: `${F}/${id}.json`,
		emit: (op: InkOp) => expect(pen.emit(op), "the gesture was applied").toBe(true),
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
	const text = s.disk.files.get(s.live);
	expect(text, "the PDF's ink file").toBeDefined();
	return ((JSON.parse(text ?? "{}") as { strokes?: { id: string }[] }).strokes ?? []).map((x) => x.id);
}

describe("Replace onto an open PDF whose strokes are only in memory", () => {
	it("strokes on screen, the ink file gone, nothing queued: refused at the plan with the PDF has-ink line; nothing loaded or written, the strokes stay", async () => {
		const s = await session();
		s.emit(draw(s.id, X));
		await s.store.flush();
		expect(fileStrokes(s), "precondition: the stroke was saved").toEqual(["whole"]);
		// Gone with no call logged: a sync or a person removed it.
		s.disk.files.delete(s.live);
		s.disk.mtimes.delete(s.live);
		const { row, look } = await trashRow(s, ["r1"]);
		const loads = vi.spyOn(s.store, "load");
		const logAt = s.disk.log.length;
		expect(await replaceRow(row, replaceHostFor(s.plugin, look))).toEqual({ replaced: false, reason: PDF_HAS_INK });
		expect(loads, "refused at the plan: Replace did not load the page").not.toHaveBeenCalled();
		expect(s.disk.log.slice(logAt), "nothing written, renamed or deleted").toEqual([]);
		expect(ids(s.pdfStore.strokes(s.id)), "the strokes on screen, as they were").toEqual(["whole"]);
	});

	it("a stroke that lands on the empty open PDF while Replace makes its copy: refused before the handover with the PDF has-ink line; the stroke stays on screen and in the ink file", async () => {
		const s = await session();
		s.emit(draw(s.id, X));
		s.emit(erase(s.id, s.pdfStore.strokes(s.id), X));
		await s.store.flush();
		expect(fileStrokes(s), "precondition: the PDF's page is empty").toEqual([]);
		const { row, look } = await trashRow(s, ["r1"]);
		const preserve = s.store.preserve.bind(s.store);
		// The pen lands as the copy starts, before the copy's own flush writes the queue out.
		vi.spyOn(s.store, "preserve").mockImplementation(async (id: string) => {
			s.emit(draw(s.id, LATE));
			return preserve(id);
		});
		expect(await replaceRow(row, replaceHostFor(s.plugin, look))).toEqual({ replaced: false, reason: PDF_HAS_INK });
		expect(ids(s.pdfStore.strokes(s.id)), "the stroke stays on screen").toEqual(["late"]);
		await s.store.flush();
		expect(fileStrokes(s), "and in the ink file").toEqual(["late"]);
	});
});
