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
const TAKES: Record<string, (path: string, all: readonly InkStroke[]) => InkOp> = {
	"a whole-stroke erase": (path, all) => erase(path, all, X, []),
	"a lasso delete": (path, all) => ({ type: "remove", path, strokes: [X], indices: [all.findIndex((s) => s.id === X.id)] }),
};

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

async function trashRow(s: Session, names: string[]): Promise<{ row: FoundRow; look: ReturnType<typeof lookups> }> {
	const src = `${T}/${s.id}-5000.json`;
	s.disk.externalWrite(src, pageText(s.id, names, { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: [PDF] }));
	const look = lookups({}, { [PDF]: BYTES });
	const row = rowFor(await runFind(s.disk, FOLDERS, look), src);
	expect(row, "precondition: the PDF's own ink, with its PDF at its path").toMatchObject({ pdf: true, pageId: s.id, canPutBack: true });
	return { row, look };
}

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

describe("PDF recovery open put-back", () => {
	it.each(["backup", "queue", "wrong", "success"])("restore with %s", async (mode) => {
		const s = await session();
		s.emit(draw(s.id, X));
		s.emit(erase(s.id, s.pdfStore.strokes(s.id), X, []));
		await s.store.flush();
		const { row: first, look } = await trashRow(s, ["r1"]);
		const src = first.path, live = F + "/" + s.id + ".json";
		const old = s.disk.files.get(live)!;
		const raw = JSON.parse(s.disk.files.get(src)!);
		const links = [{ id: "g", page: 1, strokeIds: ["r1"], target: { path: "Keep.md" } }];
		const source = JSON.stringify({ ...raw, pdfLinks: links });
		s.disk.externalWrite(src, source);
		const row = rowFor(await runFind(s.disk, FOLDERS, look), src);
		expect(row.canPutBack).toBe(true);
		const host = replaceHostFor(s.plugin, look);
		const copy = vi.spyOn(host.store, "preserve");
		const hand = vi.spyOn(s.pdfStore, "restoreRevision");
		const save = host.store.saveNow.bind(host.store);
		if (mode === "backup") copy.mockRejectedValueOnce(Error("backup"));
		if (mode === "queue") vi.spyOn(host.store, "saveNow").mockImplementationOnce(async (id, data) => {
			s.store.schedule(id, data);
		});
		if (mode === "wrong") vi.spyOn(host.store, "saveNow").mockImplementationOnce(async (id, data) => {
			await save(id, data);
			s.disk.externalWrite(live, s.disk.files.get(live)!.replace("Keep.md", "Lost.md"));
		});
		let result = await replaceRow(row, host);
		if (mode === "backup") {
			expect(result.replaced).toBe(false);
			expect(hand).not.toHaveBeenCalled();
			expect(s.disk.files.get(live)).toBe(old);
			expect(s.disk.files.get(src)).toBe(source);
			result = await replaceRow(row, host);
		}
		const kept = await copy.mock.results.at(-1)!.value;
		expect(s.disk.files.get(kept!)).toBe(old);
		expect(copy.mock.invocationCallOrder.at(-1)!).toBeLessThan(hand.mock.invocationCallOrder[0]!);
		expect(s.pdfStore.links(s.id)).toEqual(links);
		expect(s.pdfStore.carrySource(s.id)?.pdfLinks).toEqual(links);
		if (mode === "queue" || mode === "wrong") {
			expect(result.replaced, "unverified page cannot retire source").toBe(false);
			expect(s.disk.files.get(src)).toBe(source);
			expect(s.disk.files.has(src + ".put-back")).toBe(false);
			if (mode === "queue") {
				expect(s.store.hasQueuedWrite(s.id)).toBe(true);
				expect(await s.store.flushPage(s.id)).toBe(true);
				expect(JSON.parse(s.disk.files.get(live)!).pdfLinks).toEqual(links);
			} else {
				expect(JSON.parse(s.disk.files.get(live)!).pdfLinks[0].target.path).toBe("Lost.md");
			}
			expect(s.disk.files.get(src)).toBe(source);
			expect(JSON.parse(s.disk.files.get(live)!).strokes).toEqual(raw.strokes);
			return;
		}
		expect(result.replaced).toBe(true);
		expect(s.disk.files.get(src + ".put-back")).toBe(source);
		s.undo();
		s.pdfStore.save(s.id);
		await s.store.flush();
		expect(JSON.parse(s.disk.files.get(live)!).strokes).toEqual(raw.strokes);
		const reopened = await new PageStore({ vault: { adapter: s.disk } }, F).load(s.id, { restore: false });
		expect(reopened?.data.pdfLinks).toEqual(links);
		expect(reopened?.data.pdfPaths).toEqual([PDF]);
	});
});
