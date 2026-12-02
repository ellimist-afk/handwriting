// "Fix ink de-sync" puts a kept version onto an open PDF through the plugin's own fork host, with the pane's real
// controller: a gesture held on the pane refuses it, and an Undo pressed after it does not bring the page before back.
//
// The rig is ReplaceInkPdfPane.test.ts's pane (production identity, PDF store, PageStore and syncPdfControllers, mount
// stubbed). The fork host is the forkHostFor call in RegisterCommands.ts, sliced out as FlushConflictFork.test.ts does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const notices = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", async (real) => ({
	...(await real<Record<string, unknown>>()),
	Notice: class { constructor(text: string) { notices.push(text); } },
}));
import { transformSync } from "esbuild";
import commandsSource from "./RegisterCommands.ts?raw";
import HandwritingPlugin from "../main";
import { inkExternallyReloaded, inlineInk } from "../inline/InkOverlay";
import { ADOPTED_BY_KEY, PageStore } from "../persistence/PageStore";
import { forkHostFor, listForks, refreshForks, refusalFor, resetForks, type ForkHost } from "../persistence/ForkResolution";
import { ForkResolutionModal } from "../persistence/ForkResolutionModal";
import { PDF_COORD_SPACE, PdfInkStore } from "../pdf/PdfInkStore";
import { PdfInkController } from "../pdf/PdfInkController";
import { REPLACE_WORDS } from "../recover/ReplaceInk";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import type { InkStroke } from "../ink/Stroke";
import type { InkOp } from "../inline/InkHistory";
import { serializePage, type PageData } from "../model/PageData";
import { ListingAdapter, pageOf, pdfIdOf, snapshot, stroke } from "../../test/recover/findHarness";

const F = ".handwriting";
const T = `${F}/trash`;
const PDF = "Paper.pdf";
const BYTES = new TextEncoder().encode("%PDF-1.4\n" + "x".repeat(70000) + "\n%%EOF\n");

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

/** The plugin's fork host: the forkHostFor call in RegisterCommands.ts, run with `this` stood in. */
function pluginHost(self: unknown): ForkHost {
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
		inlineInk,
		inkExternallyReloaded,
		() => false,
	) as ForkHost;
}

/** The plugin with one pane on the PDF, opened the way the plugin opens one, the pane's pen, and the plugin's fork host. */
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
		installId: () => "this-device",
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
	expect(id, "the pane files ink under this PDF's id").toBe(await pdfIdOf(BYTES));
	plugin.activeInkSurface = () => ({ kind: "pdf", controller });
	plugin.notePathFor = () => null;
	// The pen held on the glass: a stroke, an erase or a lasso is live. Only `idle` is read for it here.
	let held = false;
	Object.defineProperty(controller, "idle", { configurable: true, get: () => !held });
	const pen = controller as unknown as { emit(op: InkOp): boolean; historyStep(redo: boolean): boolean };
	const host = pluginHost(plugin);
	return {
		disk,
		store,
		pdfStore,
		id,
		emit: (op: InkOp) => expect(pen.emit(op), "the gesture was applied").toBe(true),
		down: (h: boolean) => void (held = h),
		undo: () => pen.historyStep(false),
		redo: () => pen.historyStep(true),
		/** The fork host's own restore of a kept version of this PDF's ink. */
		restore(names: string[]): Promise<void> {
			if (host.restore === undefined) throw new Error("the plugin's fork host has no restore");
			return host.restore(id, kept(id, names));
		},
	};
}

type Session = Awaited<ReturnType<typeof session>>;

/** A kept version of the PDF's own ink, as a decision hands it over. */
function kept(id: string, names: string[]): PageData {
	return pageOf(id, names, { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: [PDF] });
}

/** The stroke ids in the PDF's live ink file. */
function fileStrokes(s: Session): string[] {
	const text = s.disk.files.get(`${F}/${s.id}.json`);
	expect(text, "the PDF's ink file").toBeDefined();
	return ((JSON.parse(text ?? "{}") as { strokes?: { id: string }[] }).strokes ?? []).map((x) => x.id);
}

/** The files outside the trash, with their bytes: the restore's own copy of the page before lands in the trash. */
const outsideTrash = (s: Session): string[] => snapshot(s.disk).filter((line) => !line.startsWith(`${T}/`));

describe("a kept version restored onto an open PDF, through the plugin's fork host", () => {
	it("a gesture held on the PDF's pane at the restore refuses it: the pane and the ink file are as they were; once it ends the restore goes through", async () => {
		const s = await session();
		s.emit(draw(s.id, X));
		await s.store.flush();
		const before = outsideTrash(s);
		s.down(true);
		let refused = false;
		await s.restore(["r1"]).catch(() => void (refused = true));
		expect(refused, "the restore was refused while the pen was down").toBe(true);
		expect(ids(s.pdfStore.strokes(s.id)), "the pane's ink, as it was").toEqual(["whole"]);
		expect(outsideTrash(s), "the ink file is as it was").toEqual(before);
		s.down(false);
		await s.restore(["r1"]);
		expect(ids(s.pdfStore.strokes(s.id)), "control: the gesture ended").toEqual(["r1"]);
	});

	it("an erase on the open PDF, then the restore, then Undo: the page stays as restored, in the pane and in its file", async () => {
		const s = await session();
		s.emit(draw(s.id, X));
		s.emit(erase(s.id, s.pdfStore.strokes(s.id), X, [P1, P2]));
		await s.store.flush();
		expect(fileStrokes(s), "precondition: the erase cut the stroke in two").toEqual(["piece-1", "piece-2"]);
		await s.restore(["r1", "r2"]);
		expect(ids(s.pdfStore.strokes(s.id)), "precondition: the pane shows the restored page").toEqual(["r1", "r2"]);
		s.undo();
		await s.store.flush();
		expect(ids(s.pdfStore.strokes(s.id)), "the pane after Undo").toEqual(["r1", "r2"]);
		expect(fileStrokes(s), "the file after Undo").toEqual(["r1", "r2"]);
	});

	for (const [name, take] of Object.entries(TAKES)) {
		it(`${name} on the open PDF, then the restore, then Undo: the stroke taken does not come back, in the pane or in its file`, async () => {
			// Control, with no restore: this Undo is live and brings the stroke back.
			const c = await session();
			c.emit(draw(c.id, X));
			c.emit(take(c.id, c.pdfStore.strokes(c.id)));
			expect(ids(c.pdfStore.strokes(c.id)), "control: the stroke is gone").toEqual([]);
			c.undo();
			await c.store.flush();
			expect(fileStrokes(c), "control: with no restore, Undo brings the stroke back").toEqual(["whole"]);

			const s = await session();
			s.emit(draw(s.id, X));
			s.emit(take(s.id, s.pdfStore.strokes(s.id)));
			await s.store.flush();
			expect(ids(s.pdfStore.strokes(s.id)), "precondition: the stroke is gone").toEqual([]);
			await s.restore(["r1", "r2"]);
			expect(ids(s.pdfStore.strokes(s.id)), "precondition: the pane shows the restored page").toEqual(["r1", "r2"]);
			s.undo();
			await s.store.flush();
			expect(ids(s.pdfStore.strokes(s.id)), "the pane after Undo").toEqual(["r1", "r2"]);
			expect(fileStrokes(s), "the file after Undo").toEqual(["r1", "r2"]);
		});
	}

	it("a stroke drawn on the open PDF, Undo, then the restore, then Redo: the page stays as restored, in the pane and in its file", async () => {
		// Control, with no restore: this Redo is live and brings the stroke back.
		const c = await session();
		c.emit(draw(c.id, X));
		expect(c.undo(), "control: Undo has the draw").toBe(true);
		expect(ids(c.pdfStore.strokes(c.id)), "control: the stroke is undone").toEqual([]);
		expect(c.redo(), "control: Redo has the draw").toBe(true);
		await c.store.flush();
		expect(fileStrokes(c), "control: with no restore, Redo brings the stroke back").toEqual(["whole"]);

		const s = await session();
		s.emit(draw(s.id, X));
		s.undo();
		await s.store.flush();
		expect(ids(s.pdfStore.strokes(s.id)), "precondition: the stroke is undone").toEqual([]);
		await s.restore(["r1", "r2"]);
		expect(ids(s.pdfStore.strokes(s.id)), "precondition: the pane shows the restored page").toEqual(["r1", "r2"]);
		s.redo();
		await s.store.flush();
		expect(ids(s.pdfStore.strokes(s.id)), "the pane after Redo").toEqual(["r1", "r2"]);
		expect(fileStrokes(s), "the file after Redo").toEqual(["r1", "r2"]);
	});
});

const OTHER = "Other.pdf";
const OTHER_BYTES = new TextEncoder().encode("%PDF-1.4\n" + "y".repeat(70000) + "\n%%EOF\n");
const Y = stroke("lassoed", 40);
const Z = stroke("other", 70);

/** One pane on a PDF: the id it files ink under, its pen, and its own undo. */
interface Pane {
	id: string;
	emit(op: InkOp): void;
	down(held: boolean): void;
	undo(): boolean;
	/** From here on the pane's `idle` question throws. */
	idleThrows(): void;
}

/** Two panes on Paper.pdf and one on Other.pdf, each opened as `session` opens its one, and the plugin's fork host. */
async function panes() {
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
	const bytes: Record<string, Uint8Array> = { [PDF]: BYTES, [OTHER]: OTHER_BYTES };
	const at = [PDF, PDF, OTHER];
	const roots = at.map(() => ({ isConnected: true, ownerDocument: { defaultView: win } }) as unknown as HTMLElement);
	const leaves = roots.map((root, i) => ({ view: { file: { path: at[i] }, containerEl: root } }));
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: {
			workspace: { getLeavesOfType: (type: string) => (type === "pdf" ? leaves : []) },
			vault: {
				adapter: disk,
				readBinary: async (file: { path: string }) => bytes[file.path]?.slice().buffer ?? null,
				getFileByPath: (path: string) => (path in bytes ? { path, extension: "pdf" } : null),
			},
		},
		store, pdfStore, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
		pdfCalibration: false, settings: { inkPdfColorMode: "auto" },
		installId: () => "this-device",
	});
	const resolutions: Promise<void>[] = [];
	const resolve = plugin.resolvePdfId.bind(plugin);
	plugin.resolvePdfId = (...args) => {
		const done = resolve(...args);
		resolutions.push(done);
		return done;
	};
	plugin.syncPdfControllers();
	expect(resolutions, "syncPdfControllers identified the three panes").toHaveLength(3);
	await Promise.all(resolutions);
	const controllers: PdfInkController[] = [];
	const out = roots.map((root): Pane => {
		const controller = plugin.pdfInk.get(root);
		if (controller === undefined) throw new Error("no controller on a pane");
		controllers.push(controller);
		let held = false;
		let throws = false;
		Object.defineProperty(controller, "idle", {
			configurable: true,
			get: () => {
				if (throws) throw new Error("the pane's idle question threw");
				return !held;
			},
		});
		const pen = controller as unknown as { emit(op: InkOp): boolean; historyStep(redo: boolean): boolean };
		return {
			id: plugin.pdfIds.get(root) ?? "",
			emit: (op) => expect(pen.emit(op), "the gesture was applied").toBe(true),
			down: (h) => void (held = h),
			undo: () => pen.historyStep(false),
			idleThrows: () => void (throws = true),
		};
	});
	const [one, two, other] = out as [Pane, Pane, Pane];
	expect(one.id, "Paper.pdf's pane files ink under its id").toBe(await pdfIdOf(BYTES));
	expect(two.id, "both panes on Paper.pdf file under one id").toBe(one.id);
	expect(other.id, "Other.pdf's pane files under its own id").toBe(await pdfIdOf(OTHER_BYTES));
	const first = controllers[0]!;
	plugin.activeInkSurface = () => ({ kind: "pdf", controller: first });
	plugin.notePathFor = () => null;
	return { disk, store, pdfStore, one, two, other, host: pluginHost(plugin) };
}

/** The stroke ids in a PDF's live ink file. */
function fileOf(disk: ListingAdapter, id: string): string[] {
	const text = disk.files.get(`${F}/${id}.json`);
	expect(text, "the PDF's ink file").toBeDefined();
	return ((JSON.parse(text ?? "{}") as { strokes?: { id: string }[] }).strokes ?? []).map((x) => x.id);
}

/** The files outside the trash, with their bytes. */
const outside = (disk: ListingAdapter): string[] => snapshot(disk).filter((line) => !line.startsWith(`${T}/`));
/** How many files the trash holds: a restore's copy of the page before lands there. */
const trashed = (disk: ListingAdapter): number => [...disk.files.keys()].filter((p) => p.startsWith(`${T}/`)).length;

describe("a kept version restored onto a PDF with two panes on it, and a pane on another PDF", () => {
	it("a pen down on the PDF's other pane at the restore refuses it in the write route: the panes' ink and the file are as they were; with the pen up it goes through", async () => {
		const s = await panes();
		s.one.emit(draw(s.one.id, X));
		await s.store.flush();
		const before = outside(s.disk);
		s.two.down(true);
		if (s.host.restore === undefined) throw new Error("the plugin's fork host has no restore");
		let refused = false;
		await s.host.restore(s.one.id, kept(s.one.id, ["r1"])).catch(() => void (refused = true));
		expect(refused, "the restore was refused while pane two's pen was down").toBe(true);
		expect(ids(s.pdfStore.strokes(s.one.id)), "the panes' ink, as it was").toEqual(["whole"]);
		expect(outside(s.disk), "the ink file is as it was").toEqual(before);
		s.two.down(false);
		await s.host.restore(s.one.id, kept(s.one.id, ["r1"]));
		expect(ids(s.pdfStore.strokes(s.one.id)), "control: the pen lifted, the restore goes through").toEqual(["r1"]);
	});

	it("Undo on each pane on that PDF leaves the restored page; the other PDF's pane still undoes its own step", async () => {
		const s = await panes();
		s.one.emit(draw(s.one.id, X));
		s.one.emit(erase(s.one.id, s.pdfStore.strokes(s.one.id), X, []));
		s.two.emit(draw(s.two.id, Y));
		s.two.emit({ type: "remove", path: s.two.id, strokes: [Y], indices: [s.pdfStore.strokes(s.two.id).findIndex((x) => x.id === Y.id)] });
		s.other.emit(draw(s.other.id, Z));
		s.other.emit(erase(s.other.id, s.pdfStore.strokes(s.other.id), Z, []));
		await s.store.flush();
		expect(fileOf(s.disk, s.one.id), "precondition: both strokes gone from Paper.pdf").toEqual([]);
		expect(fileOf(s.disk, s.other.id), "precondition: the stroke gone from Other.pdf").toEqual([]);
		if (s.host.restore === undefined) throw new Error("the plugin's fork host has no restore");
		await s.host.restore(s.one.id, kept(s.one.id, ["r1", "r2"]));
		expect(ids(s.pdfStore.strokes(s.one.id)), "precondition: Paper.pdf shows the restored page").toEqual(["r1", "r2"]);
		s.one.undo();
		s.two.undo();
		await s.store.flush();
		expect(ids(s.pdfStore.strokes(s.one.id)), "Paper.pdf after Undo on both its panes").toEqual(["r1", "r2"]);
		expect(fileOf(s.disk, s.one.id), "Paper.pdf's file after Undo on both its panes").toEqual(["r1", "r2"]);
		expect(s.other.undo(), "Other.pdf's pane still has its step").toBe(true);
		await s.store.flush();
		expect(ids(s.pdfStore.strokes(s.other.id)), "Other.pdf after Undo: its stroke is back").toEqual(["other"]);
		expect(fileOf(s.disk, s.other.id), "Other.pdf's file after Undo").toEqual(["other"]);
	});
});

/** A pair on this PDF ink as an adoption leaves it: this device's leg holds "mine", the other's "theirs". */
function writePair(disk: ListingAdapter, id: string): void {
	const leg = (name: string, writer?: string): string =>
		JSON.stringify({ ...JSON.parse(serializePage(kept(id, [name]))), ...(writer ? { [ADOPTED_BY_KEY]: writer } : {}) });
	disk.externalWrite(`${F}/${id}.conflict-external-t1-outgoing.json`, leg("mine", "this-device"));
	disk.externalWrite(`${F}/${id}.conflict-external-t1-incoming.json`, leg("theirs"));
}

/** The conflicts window as the command opens it: the pairs in the ink folder, listed; its buttons. */
async function openWindow(host: ForkHost): Promise<FakeEl[]> {
	await refreshForks(host, F);
	const modal = new ForkResolutionModal({} as never, host);
	const content = new FakeEl("div", new FakeDoc());
	(modal as unknown as { contentEl: FakeEl }).contentEl = content;
	await modal.onOpen();
	const all = (el: FakeEl): FakeEl[] => [...el.children].flatMap((c) => [c as FakeEl, ...all(c as FakeEl)]);
	return all(content).filter((e) => e.tagName === "button");
}

/** Two panes on Paper.pdf with one stroke saved, a pair on its ink, and the conflicts window open on it. */
async function windowOn() {
	resetForks();
	const s = await panes();
	s.one.emit(draw(s.one.id, X));
	await s.store.flush();
	writePair(s.disk, s.one.id);
	const buttons = await openWindow(s.host);
	expect(buttons.map((b) => b.textContent), "precondition: the pair is listed").toHaveLength(3);
	const listed = (): boolean => listForks().some((r) => r.pageId === s.one.id);
	const rec = listForks().find((r) => r.pageId === s.one.id);
	if (rec === undefined) throw new Error("the pair is not in the register");
	return { ...s, buttons, listed, rec };
}

/** A click on one of the window's buttons, waited out: the notices are the ones this decision showed. */
async function press(button: FakeEl, listed: () => boolean): Promise<void> {
	notices.length = 0;
	button.fire("click");
	await vi.waitFor(() => expect(notices.length > 0 || !listed(), "the decision ended").toBe(true));
	for (let i = 0; i < 80; i++) await Promise.resolve();
}

describe("the conflicts window on a PDF while a pen is down on a pane on its ink", () => {
	it("Keep this device's ink is refused with Replace's busy line: nothing is copied or written and the pair stays listed; once the pen lifts it goes through", async () => {
		resetForks();
		const s = await panes();
		s.one.emit(draw(s.one.id, X));
		await s.store.flush();
		writePair(s.disk, s.one.id);
		const buttons = await openWindow(s.host);
		expect(buttons.map((b) => b.textContent), "precondition: the pair is listed").toHaveLength(3);
		const listed = (): boolean => listForks().some((r) => r.pageId === s.one.id);
		const before = snapshot(s.disk);
		s.two.down(true);
		notices.length = 0;
		buttons[0]!.fire("click");
		await vi.waitFor(() => expect(notices.length > 0 || !listed(), "the decision ended").toBe(true));
		for (let i = 0; i < 80; i++) await Promise.resolve();
		expect(notices, "the line the window showed").toEqual([REPLACE_WORDS.pdfBusy]);
		expect(snapshot(s.disk), "nothing was copied, written or renamed").toEqual(before);
		expect(listed(), "the pair stays listed").toBe(true);
		expect(ids(s.pdfStore.strokes(s.one.id)), "the panes' ink, as it was").toEqual(["whole"]);
		// Control: the pen lifted, the same button keeps this device's ink.
		s.two.down(false);
		notices.length = 0;
		buttons[0]!.fire("click");
		await vi.waitFor(() => expect(notices.length > 0 || !listed(), "the decision ended").toBe(true));
		expect(notices, "control: no line").toEqual([]);
		expect(fileOf(s.disk, s.one.id), "control: the pen lifted, this device's ink is kept").toEqual(["mine"]);
	});

	it("Keep this device's ink with a pen that goes down on the other pane while the copy is made: Replace's busy line, the live file as it was, the copy kept, the pair still listed", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const s = await windowOn();
		// The pen goes down on pane two once the restore's copy of the page before has landed, the first time only.
		const copy = s.store.preserve.bind(s.store);
		let arm = true;
		Object.assign(s.store, {
			preserve: async (pageId: string) => {
				const to = await copy(pageId);
				if (arm) s.two.down(true);
				arm = false;
				return to;
			},
		});
		const before = outside(s.disk);
		const copies = trashed(s.disk);
		await press(s.buttons[0]!, s.listed);
		expect(arm, "precondition: the copy was made").toBe(false);
		expect(notices, "the line the window showed").toEqual([REPLACE_WORDS.pdfBusy]);
		expect(outside(s.disk), "the live file and the pair are as they were").toEqual(before);
		expect(trashed(s.disk), "the copy of the page before stays in the trash").toBe(copies + 1);
		expect(s.listed(), "the pair stays listed").toBe(true);
		expect(ids(s.pdfStore.strokes(s.one.id)), "the panes' ink, as it was").toEqual(["whole"]);
		// Control: the pen lifted, the same button keeps this device's ink.
		s.two.down(false);
		await press(s.buttons[0]!, s.listed);
		expect(notices, "control: no line").toEqual([]);
		expect(fileOf(s.disk, s.one.id), "control: the pen lifted, this device's ink is kept").toEqual(["mine"]);
	});

	it("Keep this device's ink whose copy cannot be made, every pane idle: the window's own refusal line, not the busy line", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const s = await windowOn();
		Object.assign(s.store, { preserve: async () => { throw new Error("the copy could not be made"); } });
		const line = refusalFor(s.rec, "keep-mine");
		expect(line, "precondition: the refusal line is not the busy line").not.toBe(REPLACE_WORDS.pdfBusy);
		const before = snapshot(s.disk);
		await press(s.buttons[0]!, s.listed);
		expect(notices, "the line for a copy that cannot be made").toEqual([line]);
		expect(snapshot(s.disk), "nothing was copied, written or renamed").toEqual(before);
		expect(s.listed(), "the pair stays listed").toBe(true);
	});

	it("a pen down on a pair the duplicate lock already stops: the duplicate lock's line, not the busy line, and nothing copied", async () => {
		const s = await windowOn();
		vi.spyOn(inlineInk, "duplicateLockedOn").mockReturnValue(true);
		const line = refusalFor(s.rec, "keep-mine");
		expect(line, "precondition: the refusal line is not the busy line").not.toBe(REPLACE_WORDS.pdfBusy);
		const before = snapshot(s.disk);
		s.two.down(true);
		await press(s.buttons[0]!, s.listed);
		expect(notices, "the line for a pair the duplicate lock stops").toEqual([line]);
		expect(snapshot(s.disk), "nothing was copied, written or renamed").toEqual(before);
		expect(s.listed(), "the pair stays listed").toBe(true);
	});

	it("a pen down on a pair whose PDF ink is held back from its file: the held-back line, not the busy line, and nothing copied", async () => {
		const s = await windowOn();
		// The PDF's file locked as written by a newer version: its ink is held back from the file.
		const rec = (s.pdfStore as unknown as { byId: Map<string, { futureLocked: boolean }> }).byId.get(s.one.id);
		if (rec === undefined) throw new Error("the store holds no record for the PDF");
		rec.futureLocked = true;
		expect(s.pdfStore.inkReady(s.one.id), "precondition: the PDF's ink is held back").toBe(false);
		const line = refusalFor(s.rec, "keep-mine");
		expect(line, "precondition: the refusal line is not the busy line").not.toBe(REPLACE_WORDS.pdfBusy);
		const before = snapshot(s.disk);
		s.two.down(true);
		await press(s.buttons[0]!, s.listed);
		expect(notices, "the line for a held-back pair with a pen down").toEqual([line]);
		expect(snapshot(s.disk), "nothing was copied, written or renamed").toEqual(before);
		expect(s.listed(), "the pair stays listed").toBe(true);
	});

	it("a pane whose idle question throws is taken as busy: Replace's busy line, nothing copied, the pair listed", async () => {
		const s = await windowOn();
		const before = snapshot(s.disk);
		s.two.idleThrows();
		await press(s.buttons[0]!, s.listed);
		expect(notices, "the line for a pane that cannot say").toEqual([REPLACE_WORDS.pdfBusy]);
		expect(snapshot(s.disk), "nothing was copied, written or renamed").toEqual(before);
		expect(s.listed(), "the pair stays listed").toBe(true);
		expect(ids(s.pdfStore.strokes(s.one.id)), "the panes' ink, as it was").toEqual(["whole"]);
	});

	it("the other changing button, taking the other device's ink, while a pen is down: Replace's busy line, nothing copied, the pair listed; once the pen lifts it goes through", async () => {
		const s = await windowOn();
		const before = snapshot(s.disk);
		s.two.down(true);
		await press(s.buttons[1]!, s.listed);
		expect(notices, "the line the other button showed").toEqual([REPLACE_WORDS.pdfBusy]);
		expect(snapshot(s.disk), "nothing was copied, written or renamed").toEqual(before);
		expect(s.listed(), "the pair stays listed").toBe(true);
		expect(ids(s.pdfStore.strokes(s.one.id)), "the panes' ink, as it was").toEqual(["whole"]);
		// Control: the pen lifted, the same button takes the other device's ink.
		s.two.down(false);
		await press(s.buttons[1]!, s.listed);
		expect(notices, "control: no line").toEqual([]);
		expect(fileOf(s.disk, s.one.id), "control: the pen lifted, the other device's ink is taken").toEqual(["theirs"]);
	});
});
