import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PdfInkStore } from "./PdfInkStore";
import { emptyPage, parsePage, serializePage, serializePageSliced, type PageData } from "../model/PageData";
import { computeBBox } from "../ink/Stroke";
import type { InkStroke } from "../ink/Stroke";
import type { PenSample } from "../input/PointerRouter";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";
import { getEraserRadiusPx, setEraserRadiusPx, setEraserWholeStrokes } from "../inline/InkOverlay";
import { setMouseInk } from "../inline/MouseInk";
import { fakeEl } from "../../test/routerHarness";
import { pickLinkTarget } from "../commands/LassoLinkPicker";
import { centerlineSmoothed, flattenStrokeShaped, inkShapingEnabled, setInkShaping } from "../ink/InkShape";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { getInkColorHex, setInkColorHex } from "../ink/InkColor";
import { PdfInkController } from "./PdfInkController";

const shown = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class Notice {
		constructor(message: string) {
			shown.push(message);
		}
	}
	return { ...actual, Notice };
});

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({ probeViewer: () => probe.current, viewerCanvasOf: () => null, wholePageCanvasOf: () => null }));

vi.mock("../commands/LassoLinkPicker", () => ({ pickLinkTarget: vi.fn() }));

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const NOT_READY = "Handwriting: this PDF's ink is not ready - try again in a moment";
const SCALE = 2;
const TIP = 1;

type PdfLink = { id: string; page: number; strokeIds: string[]; target: { path: string } };
type Outcome = "linked" | "refused" | "cancelled";
type LinkApi = {
	linkSelected(): Promise<Outcome> | null;
	pdfLinkChromeAt(pageNumber: number, p: { x: number; y: number }): "button" | string | null;
};
type LinkStore = {
	links(id: string): readonly PdfLink[];
	carryLinksInto(now: string, from: PageData | null): boolean;
};
const api = (c: PdfInkController) => c as unknown as LinkApi;

let scroller: ReturnType<typeof fakeEl> & Record<string, unknown>;

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	if (typeof (globalThis as { addEventListener?: unknown }).addEventListener !== "function") {
		vi.stubGlobal("addEventListener", () => {});
		vi.stubGlobal("removeEventListener", () => {});
	}
	vi.useFakeTimers();
	shown.length = 0;
	resetTipModeForTest();
	setMouseInk(false);
	vi.mocked(pickLinkTarget).mockReset();
	vi.spyOn(PdfInkController.prototype, "mount").mockImplementation(() => {});
	scroller = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
	scroller.querySelector = () => null;
	probe.current = {
		scroller, scaleFactor: SCALE, scaleSource: "test",
		pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true }],
	};
});
afterEach(() => {
	setEraserWholeStrokes(true);
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function line(id: string, x: number, y: number, length = 15): InkStroke {
	const points = [];
	for (let i = 0; i <= length; i++) points.push({ x: x + i, y, pressure: 0.5, t: i * 8 });
	return { id, page: 1, tool: "pen", color: "#111111", width: 2, createdAt: 0, points, bbox: computeBBox(points, 4) };
}
function column(id: string, x: number, y: number, length = 15): InkStroke {
	const points = [];
	for (let i = 0; i <= length; i++) points.push({ x, y: y + i, pressure: 0.5, t: i * 8 });
	return { id, page: 1, tool: "pen", color: "#111111", width: 2, createdAt: 0, points, bbox: computeBBox(points, 4) };
}
const ids = (strokes: readonly { id: string }[]) => strokes.map((s) => s.id);

function noteFile(path: string): TFile {
	const name = path.split("/").pop()!;
	return Object.assign(new TFile(), { path, extension: "md", name, basename: name.replace(/\.md$/, "") });
}

function vault() {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
	};
	adapter.list = async (folder) => ({
		files: [...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	const bytes = new TextEncoder().encode("%PDF-1.4\n" + "x".repeat(70000) + "\n%%EOF\n");
	const notes = new Set<string>(["Note.md", "Note2.md", "Note3.md"]);
	const data = { current: null as Record<string, unknown> | null };
	const local = new Map<string, unknown>();
	return { adapter, pdfs: new Map([["Paper.pdf", bytes]]), notes, data, local };
}
type Vault = ReturnType<typeof vault>;

function mutate(v: Vault) {
	const after = v.pdfs.get("Paper.pdf")!.slice();
	after[100] = 121;
	v.pdfs.set("Paper.pdf", after);
}

type Leaf = { view: { file: { path: string } | undefined; containerEl: HTMLElement } };
type Pane = { root: HTMLElement; leaf: Leaf; controller: PdfInkController };

function session(v: Vault) {
	const store = new PageStore({ vault: { adapter: v.adapter } } as never);
	const pdfStore = new PdfInkStore();
	pdfStore.attachHost({
		load: (id, options) => store.load(id, options),
		schedule: (id, data) => store.schedule(id, data),
		notice: () => {},
		prepareExternalAdoption: (id, outgoing) => store.prepareExternalAdoption(id, outgoing, "pdf"),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
	});
	const leaves: Leaf[] = [];
	const vaultOn = new Map<string, ((...a: unknown[]) => unknown)[]>();
	const fileAt = (p: string) => (v.pdfs.has(p) ? { path: p, extension: "pdf" } : v.notes.has(p) ? noteFile(p) : null);
	const app = {
		workspace: {
			layoutReady: true,
			getLeavesOfType: (type: string) => (type === "pdf" ? leaves : []),
			openLinkText: vi.fn(),
		},
		vault: {
			adapter: v.adapter,
			readBinary: async (file: { path: string }) => v.pdfs.get(file.path)!.slice().buffer,
			getFileByPath: fileAt,
			getAbstractFileByPath: fileAt,
			getFiles: () => [...[...v.pdfs.keys()].map((path) => ({ path, extension: "pdf" })), ...[...v.notes].map(noteFile)],
			getMarkdownFiles: () => [...v.notes].map(noteFile),
			renameHandlers: () => vaultOn.get("rename") ?? [],
			on: (name: string, handler: (...a: unknown[]) => unknown) => {
				vaultOn.set(name, [...(vaultOn.get(name) ?? []), handler]);
				return {};
			},
		},
		fileManager: { generateMarkdownLink: (file: TFile) => `[[${file.path}]]` },
		loadLocalStorage: (key: string) => v.local.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => {
			if (value === null) v.local.delete(key);
			else v.local.set(key, value);
		},
	};
	const plugin = Object.create(HandwritingPlugin.prototype) as any;
	Object.assign(plugin, {
		app, store, pdfStore, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
		pdfCalibration: false,
		registerEvent: () => {},
		register: () => {},
		freshInstall: v.data.current === null,
		settingsTimer: null, settingsDirty: false, settingsWriting: null, settingsWriteAgain: false, settingsReadFailed: false,
		loadData: async () => (v.data.current === null ? null : JSON.parse(JSON.stringify(v.data.current))),
		saveData: async (d: unknown) => {
			v.data.current = JSON.parse(JSON.stringify(d));
		},
	});
	plugin.settings = plugin.settingsFrom(v.data.current);
	plugin.settingsBaseline = plugin.settingsSnapshot(plugin.settings);
	plugin.onloadVaultEvents();
	const resolutions: Promise<void>[] = [];
	const resolve = plugin.resolvePdfId as (...args: unknown[]) => Promise<void>;
	plugin.resolvePdfId = function (this: unknown, ...args: unknown[]) {
		const done = resolve.apply(this, args);
		resolutions.push(done);
		return done;
	};
	const passes: Promise<void>[] = [];
	const check = plugin.onPdfModified as (...args: unknown[]) => Promise<void>;
	plugin.onPdfModified = function (this: unknown, ...args: unknown[]) {
		const done = check.apply(this, args);
		passes.push(done);
		return done;
	};
	async function renameNote(from: string, to: string) {
		v.notes.delete(from);
		v.notes.add(to);
		for (const handler of vaultOn.get("rename") ?? []) await handler(noteFile(to), from);
	}
	return { store, pdfStore, plugin, app, leaves, resolutions, passes, renameNote, links: pdfStore as unknown as LinkStore };
}
type Session = ReturnType<typeof session>;

async function openPane(s: Session, path = "Paper.pdf"): Promise<Pane> {
	const win = {
		devicePixelRatio: 1,
		navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
		setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
		clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
		requestAnimationFrame: () => 0,
		cancelAnimationFrame() {},
		getComputedStyle: () => ({ position: "relative" }),
	};
	const root = { isConnected: true, ownerDocument: { defaultView: win } } as unknown as HTMLElement;
	const leaf: Leaf = { view: { file: { path }, containerEl: root } };
	s.leaves.push(leaf);
	const before = s.resolutions.length;
	s.plugin.syncPdfControllers();
	expect(s.resolutions.length, "premise: the sync identified the new pane").toBe(before + 1);
	await s.resolutions[before];
	const controller = s.plugin.pdfInk.get(root) as PdfInkController;
	expect(controller, "premise: a real controller").toBeInstanceOf(PdfInkController);
	expect(s.plugin.pdfIds.get(root), "production resolution must bind a PDF identity").toMatch(/^pdf-[0-9a-f]+(?:-\d+)?$/);
	(controller as unknown as { bindTo(el: unknown): void }).bindTo(scroller);
	return { root, leaf, controller };
}
const idOf = (s: Session, pane: Pane) => s.plugin.pdfIds.get(pane.root) as string;

const at = (x: number, y: number): PenSample => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
const penEv = (buttons: number) => ({ pointerType: "pen", buttons, button: -1 }) as unknown as PointerEvent;
type PenApi = { penDown(s: PenSample, ev?: PointerEvent): void; penRaw(s: PenSample[], ev?: PointerEvent): void; penUp(ev?: PointerEvent): void };
const pen = (c: PdfInkController) => c as unknown as PenApi;

function contact(c: PdfInkController, points: readonly (readonly [number, number])[]) {
	pen(c).penDown(at(points[0]![0], points[0]![1]), penEv(TIP));
	for (const [x, y] of points.slice(1)) pen(c).penRaw([at(x, y)], penEv(TIP));
	pen(c).penUp(penEv(TIP));
}
const box = (x0: number, y0: number, x1: number, y1: number) =>
	[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]] as const;
function around(...strokes: InkStroke[]) {
	const xs = strokes.flatMap((s) => s.points.map((p) => p.x * SCALE));
	const ys = strokes.flatMap((s) => s.points.map((p) => p.y * SCALE));
	return box(Math.min(...xs) - 12, Math.min(...ys) - 12, Math.max(...xs) + 12, Math.max(...ys) + 12);
}
const undo = (c: PdfInkController) => (c as unknown as { historyStep(redo: boolean): boolean }).historyStep(false);
const redo = (c: PdfInkController) => (c as unknown as { historyStep(redo: boolean): boolean }).historyStep(true);

function select(pane: Pane, strokes: InkStroke[]) {
	setTipMode("lasso");
	contact(pane.controller, around(...strokes));
	expect(pane.controller.hasSelection, "precondition: the lasso selected the strokes").toBe(true);
}

async function pick(pane: Pane, path: string): Promise<Outcome> {
	vi.mocked(pickLinkTarget).mockResolvedValueOnce(noteFile(path));
	const asked = api(pane.controller).linkSelected();
	expect(asked, "the link is offered with strokes selected").not.toBeNull();
	const outcome = await asked!;
	await vi.advanceTimersByTimeAsync(0);
	return outcome;
}

function holdPicker() {
	let choose: (file: TFile | null) => void = () => {};
	const open = new Promise<TFile | null>((r) => (choose = r));
	vi.mocked(pickLinkTarget).mockImplementationOnce(() => open);
	return choose;
}

async function linkStrokes(s: Session, pane: Pane, strokes: InkStroke[], path = "Note.md"): Promise<PdfLink> {
	const id = idOf(s, pane);
	const before = new Set(ids(s.links.links(id)));
	select(pane, strokes);
	expect(await pick(pane, path), "the link was made").toBe("linked");
	const made = s.links.links(id).filter((l) => !before.has(l.id));
	expect(made, "one new link").toHaveLength(1);
	return made[0]!;
}

const linkIn = (s: Session, id: string, linkId: string) => s.links.links(id).find((l) => l.id === linkId);

function fileLinks(v: Vault, s: Session, id: string): PdfLink[] {
	const raw = v.adapter.files.get(s.store.path(id));
	expect(raw, `ink file exists for ${id}`).toBeDefined();
	return (JSON.parse(raw!).pdfLinks ?? []) as PdfLink[];
}

function tagAt(c: PdfInkController, linkId: string): { x: number; y: number } | null {
	for (let y = 0; y <= 800; y += 4) {
		for (let x = 0; x <= 600; x += 4) if (api(c).pdfLinkChromeAt(1, { x, y }) === linkId) return { x, y };
	}
	return null;
}

async function clickTag(pane: Pane, linkId: string) {
	const p = tagAt(pane.controller, linkId);
	expect(p, `the tag of ${linkId} is drawn`).not.toBeNull();
	const listener = scroller.handlers.get("click");
	expect(listener, "the pane listens for a click on its scroller").toBeDefined();
	listener!({
		type: "click", pointerType: "mouse", clientX: p!.x, clientY: p!.y, button: 0, buttons: 0, target: scroller,
		preventDefault: vi.fn(), stopPropagation: vi.fn(),
	} as unknown as Event);
	await vi.advanceTimersByTimeAsync(0);
}

async function catchUp(s: Session, pane: Pane, now: string) {
	for (let n = 0; n < 10 && s.plugin.pdfIds.get(pane.root) !== now; n++) {
		await vi.advanceTimersByTimeAsync(1000);
		await Promise.all(s.passes);
	}
	expect(s.plugin.pdfIds.get(pane.root), "the busy pane moved once it went idle").toBe(now);
	await s.store.flush();
}

function oneLinkPerStroke(links: readonly PdfLink[]) {
	const all = links.flatMap((l) => l.strokeIds);
	expect(all.length, `no stroke in two links: ${JSON.stringify(links)}`).toBe(new Set(all).size);
}

it("B1: a reticle erase of one end of one of two linked strokes: the link names the pieces and both strokes, tag drawn", async () => {
	const v = vault();
	const s = session(v);
	const pane = await openPane(s);
	const id = idOf(s, pane);
	const a = line("a", 100, 100, 60);
	const b = line("b", 100, 130, 60);
	s.pdfStore.commit(id, a);
	s.pdfStore.commit(id, b);
	const made = await linkStrokes(s, pane, [a, b]);
	expect([...made.strokeIds].sort()).toEqual(["a", "b"]);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	contact(pane.controller, [[158 * SCALE, 100 * SCALE]]);
	const present = ids(s.pdfStore.strokes(id));
	expect(present, "premise: the erase replaced a with its piece").not.toContain("a");
	const pieces = present.filter((x) => x !== "b");
	expect(pieces.length, "premise: a piece of a is left").toBeGreaterThan(0);
	expect(linkIn(s, id, made.id)?.strokeIds, "the link keeps both strokes and names every piece").toEqual(
		expect.arrayContaining(["a", "b", ...pieces]));
	expect(tagAt(pane.controller, made.id), "the tag is drawn").not.toBeNull();
	await s.store.flush();
	expect(fileLinks(v, s, id).find((l) => l.id === made.id)?.strokeIds, "and so does the saved link").toEqual(
		expect.arrayContaining(["a", "b", ...pieces]));
});

it("B1 (bytes): the same reticle erase saves the same strokes with a link as without one, ids by position", async () => {
	const saved = async (linked: boolean) => {
		const v = vault();
		const s = session(v);
		const pane = await openPane(s);
		const id = idOf(s, pane);
		const a = line("a", 100, 100, 60);
		const b = line("b", 100, 130, 60);
		s.pdfStore.commit(id, a);
		s.pdfStore.commit(id, b);
		if (linked) await linkStrokes(s, pane, [a, b]);
		setEraserWholeStrokes(false);
		setTipMode("eraser");
		contact(pane.controller, [[158 * SCALE, 100 * SCALE]]);
		await s.store.flush();
		const strokes = (JSON.parse(v.adapter.files.get(s.store.path(id))!) as { strokes: { id: string }[] }).strokes;
		expect(strokes.map((st) => st.id), "premise: a piece of a and b are saved").toHaveLength(2);
		const at = new Map(strokes.map((st, i) => [st.id, `#${i}`]));
		return JSON.stringify(strokes).replace(/"id":"([^"]+)"/g, (_m, x: string) => `"id":"${at.get(x) ?? x}"`);
	};
	expect(await saved(true)).toBe(await saved(false));
});

it.each(["draw", "erase", "idle"])("C1: a peer can %s during an erase without joining its undo step", async action => {
	const v = vault(), s = session(v), pane = await openPane(s), peer = await openPane(s);
	const id = idOf(s, pane);
	expect(idOf(s, peer)).toBe(id);
	const a = line("a", 100, 100, 60), b = line("b", 100, 175, 60);
	for (const stroke of [a, b]) s.pdfStore.commit(id, stroke);
	await s.store.flush();
	const saved = () => (JSON.parse(v.adapter.files.get(s.store.path(id))!) as { strokes: InkStroke[] }).strokes;
	const original = saved()[0]!;
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	pen(pane.controller).penDown(at(130 * SCALE, 100 * SCALE), penEv(TIP));
	const pieces = ids(s.pdfStore.strokes(id)).filter(x => x !== b.id);
	expect(pieces).toHaveLength(2);
	if (action === "draw") {
		setTipMode("nib");
		contact(peer.controller, [[200, 420], [230, 420], [260, 420]]);
	} else if (action === "erase") {
		setEraserWholeStrokes(true);
		contact(peer.controller, [[130 * SCALE, 175 * SCALE]]);
	}
	await vi.runAllTimersAsync();
	await s.store.flush();
	const gap = saved();
	if (action !== "idle") expect(ids(gap).slice(0, 2)).toEqual(pieces);
	const rest = action === "idle" ? gap.slice(1) : gap.slice(2);
	expect(rest).toHaveLength(action === "draw" ? 2 : action === "erase" ? 0 : 1);
	pen(pane.controller).penUp(penEv(TIP));
	await s.store.flush();
	const split = saved();
	expect(ids(split)).toEqual([...pieces, ...ids(rest)]);
	const check = async (expected: InkStroke[]) => {
		await vi.runAllTimersAsync();
		await s.store.flush();
		expect(saved()).toEqual(expected);
		const reopened = session(v);
		await reopened.pdfStore.ensureLoaded(id);
		expect(ids(reopened.pdfStore.strokes(id))).toEqual(ids(expected));
	};
	expect(undo(pane.controller)).toBe(true);
	await check([original, ...rest]);
	expect(redo(pane.controller)).toBe(true);
	await check(split);
});

it.each(["original", "cleared", "late"])("a changed PDF after restart takes only the owed %s link", async state => {
	const v = vault(), first = session(v), path = "Paper.pdf";
	const id = idOf(first, await openPane(first));
	const old = line("old", 20, 20), given = line("given", 40, 40), fresh = line("fresh", 60, 60);
	const link = group("found", state === "original" ? old.id : given.id);
	const found = paper(id, [old, given, fresh], [link, group("new", fresh.id)]);
	found.pdfPaths = [path, "Other.pdf"];
	for (const page of [found, paper(keptId, [old, given])]) {
		v.adapter.externalWrite(first.store.path(page.pageId), serializePage(page));
	}
	v.local.set("handwriting-pdf-owed-leaves", JSON.stringify([{
		id, from: keptId, path, had: [old.id, given.id], delivered: [given.id],
		deliveredLinks: state === "cleared" ? [link.id] : [],
	}]));
	const s = session(v), pane = await openPane(s);
	expect(idOf(s, pane)).toBe(id);
	s.plugin.attachPdfPendingDeletes();
	mutate(v);
	await s.plugin.onPdfModified(path);
	const now = idOf(s, pane);
	expect(now).not.toBe(id);
	await s.store.flush();
	const expected = state === "late" ? [link, group("new", fresh.id)] : [group("new", fresh.id)];
	expect(ids(s.pdfStore.strokes(now))).toEqual([old.id, given.id, fresh.id]);
	expect(fileLinks(v, s, now)).toEqual(expected);
	const reopened = session(v);
	await reopened.pdfStore.ensureLoaded(now);
	expect(reopened.pdfStore.links(now)).toEqual(expected);
});

it.each(["split", "erase"])("a second cut in one drag leaves no intermediate link member after undo and relink (%s)", async action => {
	const v = vault(), s = session(v), pane = await openPane(s), peer = await openPane(s);
	const id = idOf(s, pane), a = line("a", 80, 100, 160);
	s.pdfStore.commit(id, a);
	const original = await linkStrokes(s, pane, [a]);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	const drag = pen(pane.controller);
	drag.penDown(at(160 * SCALE, 100 * SCALE), penEv(TIP));
	const [middle, right] = s.pdfStore.strokesOnPage(id, 1);
	expect(right).toBeDefined();
	setEraserWholeStrokes(action === "erase");
	drag.penRaw([at(120 * SCALE, 100 * SCALE)], penEv(TIP));
	drag.penUp(penEv(TIP));
	const pieces = ids(s.pdfStore.strokes(id));
	expect(pieces).toHaveLength(action === "erase" ? 1 : 3);
	expect(pieces).not.toContain(middle!.id);
	await s.store.flush();
	const cut = fileLinks(v, s, id);
	expect(undo(pane.controller)).toBe(true);
	expect(ids(s.pdfStore.strokes(id))).toEqual([a.id]);
	await s.store.flush();
	const undone = fileLinks(v, s, id);
	const replacement = await linkStrokes(s, peer, [a], "Note2.md");
	await s.store.flush();
	expect(fileLinks(v, s, id)).toEqual([replacement]);
	expect(cut).toEqual(undone);
	expect(cut.map(g => g.id)).toEqual([original.id]);
	expect(cut[0]!.strokeIds.slice().sort()).toEqual([a.id, ...pieces].sort());
	expect(s.pdfStore.linksFit(id, [group("gone", middle!.id)])).toBe(false);
	expect(redo(pane.controller)).toBe(true);
	await s.store.flush();
	expect(fileLinks(v, s, id)).toEqual([{ ...replacement, strokeIds: [a.id, ...pieces] }]);
	const reopened = session(v);
	await reopened.pdfStore.ensureLoaded(id);
	expect(reopened.pdfStore.links(id)).toEqual([{ ...replacement, strokeIds: pieces }]);
});

it.each(["set", "carry"])("a second pane can %s a link on the live pieces before lift", async action => {
	const v = vault(), s = session(v), pane = await openPane(s), peer = await openPane(s);
	const id = idOf(s, pane), a = line("a", 100, 100, 60);
	s.pdfStore.commit(id, a);
	await s.store.flush();
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	pen(pane.controller).penDown(at(130 * SCALE, 100 * SCALE), penEv(TIP));
	const target = idOf(s, peer), pieces = s.pdfStore.strokesOnPage(target, 1);
	expect(pieces).toHaveLength(2);
	const link = group("live", ...ids(pieces));
	const accepted = action === "set" ? s.pdfStore.setLinks(target, [link])
		: s.pdfStore.carryLinksInto(target, paper(keptId, pieces, [link]));
	expect(accepted).toBe(true);
	pen(pane.controller).penUp(penEv(TIP));
	await s.store.flush();
	expect(fileLinks(v, s, id)).toEqual([link]);
	const reopened = session(v);
	await reopened.pdfStore.ensureLoaded(id);
	expect(ids(reopened.pdfStore.strokes(id))).toEqual(ids(pieces));
	expect(reopened.pdfStore.links(id)).toEqual([link]);
});

async function savedAfterErase(v: Vault, s: Session, id: string) {
	await vi.runAllTimersAsync();
	await s.store.flush();
	const bytes = v.adapter.files.get(s.store.path(id))!;
	const strokes = (JSON.parse(bytes) as { strokes: InkStroke[] }).strokes;
	const reopened = session(v);
	await reopened.pdfStore.ensureLoaded(id);
	expect(ids(reopened.pdfStore.strokes(id))).toEqual(ids(strokes));
	return { bytes, strokes };
}

it.each(["erase", "split", "own"])("a second cut during a held erase respects the other pane (%s)", async action => {
	const v = vault(), s = session(v), pane = await openPane(s), peer = await openPane(s);
	const id = idOf(s, pane), a = line("a", 80, 100, 160);
	s.pdfStore.commit(id, a);
	const initial = await savedAfterErase(v, s, id);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	const drag = pen(pane.controller);
	drag.penDown(at(160 * SCALE, 100 * SCALE), penEv(TIP));
	const pieces = ids(s.pdfStore.strokesOnPage(id, 1));
	expect(pieces).toHaveLength(2);
	setEraserWholeStrokes(action === "erase");
	if (action === "own") drag.penRaw([at(120 * SCALE, 100 * SCALE)], penEv(TIP));
	else contact(peer.controller, [[120 * SCALE, 100 * SCALE]]);
	drag.penUp(penEv(TIP));
	const cut = await savedAfterErase(v, s, id);
	expect(cut.strokes).toHaveLength(action === "erase" ? 1 : 3);
	expect(ids(cut.strokes)).not.toContain(pieces[0]);
	expect(ids(cut.strokes)).toContain(pieces[1]);
	expect(undo(pane.controller)).toBe(true);
	const undone = await savedAfterErase(v, s, id);
	if (action === "own") expect(undone.strokes).toEqual(initial.strokes);
	else {
		expect(new Set(ids(undone.strokes)).size).toBe(undone.strokes.length);
		expect(undone.bytes).toBe(cut.bytes);
	}
	expect(pane.controller.history.depth.undone).toBe(action === "own" ? 1 : 0);
	expect(redo(pane.controller)).toBe(action === "own");
	const redone = await savedAfterErase(v, s, id);
	expect(redone.strokes).toEqual(cut.strokes);
	if (action !== "own") expect(redone.bytes).toBe(cut.bytes);
});

it.each([false, true])("undo keeps a stroke above ink restored below it during the drag (whole %s)", async whole => {
	const v = vault(), s = session(v), pane = await openPane(s), peer = await openPane(s);
	const id = idOf(s, pane);
	for (const [i, name] of ["bottom", "left", "a", "right"].entries()) {
		s.pdfStore.commit(id, line(name, 100, 50 + i * 60, 60));
	}
	const initial = await savedAfterErase(v, s, id);
	setEraserWholeStrokes(true);
	setTipMode("eraser");
	contact(peer.controller, [[130 * SCALE, 50 * SCALE]]);
	expect(ids(s.pdfStore.strokes(id))).toEqual(["left", "a", "right"]);
	setEraserWholeStrokes(whole);
	pen(pane.controller).penDown(at(130 * SCALE, 170 * SCALE), penEv(TIP));
	expect(undo(peer.controller)).toBe(true);
	pen(pane.controller).penUp(penEv(TIP));
	const cut = await savedAfterErase(v, s, id);
	expect(ids(cut.strokes).slice(0, 2)).toEqual(["bottom", "left"]);
	expect(ids(cut.strokes)).not.toContain("a");
	expect(undo(pane.controller)).toBe(true);
	const restored = await savedAfterErase(v, s, id);
	expect(ids(restored.strokes)).toEqual(["bottom", "left", "a", "right"]);
	expect(restored.strokes).toEqual(initial.strokes);
	expect(redo(pane.controller)).toBe(true);
	expect((await savedAfterErase(v, s, id)).strokes).toEqual(cut.strokes);
});

it("undo returns a peer stroke drawn and then cut during the same drag exactly once", async () => {
	const v = vault(), s = session(v), pane = await openPane(s), peer = await openPane(s);
	const id = idOf(s, pane);
	s.pdfStore.commit(id, line("a", 100, 100, 60));
	const initial = await savedAfterErase(v, s, id);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	const drag = pen(pane.controller);
	drag.penDown(at(130 * SCALE, 100 * SCALE), penEv(TIP));
	setTipMode("nib");
	contact(peer.controller, [[160, 420], [260, 420], [360, 420]]);
	const gap = await savedAfterErase(v, s, id);
	expect(gap.strokes).toHaveLength(3);
	const drawn = gap.strokes[2]!;
	setTipMode("eraser");
	drag.penRaw([at(260, 420)], penEv(TIP));
	drag.penUp(penEv(TIP));
	const cut = await savedAfterErase(v, s, id);
	expect(ids(cut.strokes)).not.toContain(drawn.id);
	expect(cut.strokes).toHaveLength(4);
	expect(undo(pane.controller)).toBe(true);
	expect((await savedAfterErase(v, s, id)).strokes).toEqual([...initial.strokes, drawn]);
	expect(redo(pane.controller)).toBe(true);
	expect((await savedAfterErase(v, s, id)).strokes).toEqual(cut.strokes);
});

async function cutLinkedStroke() {
	const v = vault(), s = session(v);
	const pane = await openPane(s), id = idOf(s, pane);
	const a = line("a", 100, 100, 60), b = line("b", 100, 175, 60);
	s.pdfStore.commit(id, a);
	s.pdfStore.commit(id, b);
	const made = await linkStrokes(s, pane, [a]);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	contact(pane.controller, [[130 * SCALE, 100 * SCALE]]);
	const pieces = ids(s.pdfStore.strokes(id)).filter(x => x !== b.id);
	expect(pieces).toHaveLength(2);
	const cut = linkIn(s, id, made.id)!;
	expect(cut.strokeIds).toEqual(["a", ...pieces]);
	return { v, s, pane, id, a, b, cut };
}

it.each([false, true])("H1: redo follows a relinked parent but keeps an explicit piece edit (%s)", async explicit => {
	const { v, s, pane, id, a, cut } = await cutLinkedStroke();
	const peer = await openPane(s);
	const pieces = cut.strokeIds.slice(1);
	if (explicit) {
		peer.controller.selectionPage = 1;
		peer.controller.selected = [pieces[0]!];
		expect(await pick(peer, "Note3.md")).toBe("linked");
	}
	expect(undo(pane.controller)).toBe(true);
	const next = await linkStrokes(s, peer, [a], "Note2.md");
	expect(redo(pane.controller)).toBe(true);
	const owners = (links: readonly PdfLink[]) => pieces.map(p => links.find(g => g.strokeIds.includes(p))?.target.path);
	const targets = [explicit ? "Note3.md" : "Note2.md", "Note2.md"];
	expect(owners(s.links.links(id))).toEqual(targets);
	expect(undo(peer.controller)).toBe(true);
	expect(owners(s.links.links(id))).toEqual([explicit ? "Note3.md" : "Note.md", "Note.md"]);
	expect(redo(peer.controller)).toBe(true);
	oneLinkPerStroke(s.links.links(id));
	await s.store.flush();
	expect(owners(fileLinks(v, s, id))).toEqual(targets);
	const again = session(v);
	await again.pdfStore.ensureLoaded(id);
	expect(owners(again.links.links(id))).toEqual(targets);
	expect(linkIn(again, id, cut.id)).toBeUndefined();
	expect(linkIn(again, id, next.id)?.strokeIds).toEqual(pieces.slice(explicit ? 1 : 0));
});

it.each(["reload", "adopt", "restore", "peer"])("H2: two undos and redos after a saved split via %s", async mode => {
	const { v, s, pane, id, a, b, cut } = await cutLinkedStroke();
	await s.store.flush();
	const strokes = [...s.pdfStore.strokes(id)], pieces = cut.strokeIds.slice(1);
	const link = mode === "peer" ? { ...cut, target: { path: "Note2.md" } } : cut;
	const saved = paper(id, strokes, [{ ...link, strokeIds: pieces }]);
	if (mode === "restore") expect(s.pdfStore.restoreRevision(id, saved)).toBe(true);
	else {
		if (mode === "peer") v.adapter.externalWrite(s.store.path(id), serializePage(saved));
		if (mode === "adopt") expect((await s.pdfStore.adoptExternal(id, () => true)).outcome).toBe("adopted");
		else await s.pdfStore.reloadExternal(id);
	}
	expect(s.links.links(id)).toEqual(saved.pdfLinks);
	expect(undo(pane.controller)).toBe(true);
	expect(ids(s.pdfStore.strokes(id))).toEqual([a.id, b.id]);
	expect(linkIn(s, id, link.id)?.strokeIds).toContain(a.id);
	expect(undo(pane.controller)).toBe(true);
	if (mode === "peer") {
		expect(linkIn(s, id, link.id)?.target).toEqual(link.target);
		return;
	}
	expect(s.links.links(id)).toEqual([]);
	expect(tagAt(pane.controller, link.id)).toBeNull();
	await s.store.flush();
	expect(fileLinks(v, s, id)).toEqual([]);
	expect(redo(pane.controller)).toBe(true);
	expect(tagAt(pane.controller, link.id)).not.toBeNull();
	expect(redo(pane.controller)).toBe(true);
	expect(ids(s.pdfStore.strokes(id))).toEqual(ids(strokes));
	await s.store.flush();
	const again = session(v);
	await again.pdfStore.ensureLoaded(id);
	expect(again.links.links(id)).toEqual(saved.pdfLinks);
});

it.each(["evict", "fork", "clear", "stale"])("M2: %s retires only the abandoned link registration", async action => {
	const s = session(vault()), pane = await openPane(s), peer = await openPane(s), id = idOf(s, pane);
	const a = line("a", 100, 100, 60), b = line("b", 100, 170, 60);
	for (const stroke of [a, b]) s.pdfStore.commit(id, stroke);
	const registrations = vi.spyOn(s.pdfStore, "rememberLinkStep");
	await linkStrokes(s, peer, [b]);
	await linkStrokes(s, pane, [a], "Note2.md");
	const surviving = registrations.mock.calls[0]![0], retired = registrations.mock.calls[1]![0];
	expect(s.pdfStore.linkSides(retired)).not.toBe(retired);
	if (action === "clear") pane.controller.history.clear();
	else if (action === "stale") {
		await linkStrokes(s, peer, [a], "Note3.md");
		expect(undo(pane.controller)).toBe(true);
		expect(pane.controller.history.depth).toEqual({ done: 0, undone: 0 });
	} else {
		if (action === "fork") expect(undo(pane.controller)).toBe(true);
		for (let i = 0; i < (action === "fork" ? 1 : 100); i++) {
			const key = "gone" + i;
			s.pdfStore.commit(id, line(key, 100, 250));
			pane.controller.selected = [key];
			pane.controller.selectionPage = 1;
			expect(pane.controller.deleteSelection()).toBe(true);
		}
	}
	expect(s.pdfStore.linkSides(retired)).toBe(retired);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	contact(pane.controller, [[130 * SCALE, 170 * SCALE]]);
	const pieces = ids(s.pdfStore.strokes(id)).filter(x => x !== a.id);
	expect(pieces).toHaveLength(2);
	expect(s.pdfStore.linkSides(surviving).after[0]?.strokeIds).toEqual(["b", ...pieces]);
	expect(s.pdfStore.linkSides(retired)).toBe(retired);
});

it("F1: a partial erase leaves another stroke free to link without losing the original member", async () => {
	const { s, pane, id, b, cut } = await cutLinkedStroke();
	const ink = JSON.stringify(s.pdfStore.strokes(id));
	const next = await linkStrokes(s, pane, [b], "Note2.md");
	expect(s.links.links(id)).toEqual([cut, next]);
	expect(next.strokeIds).toEqual(["b"]);
	expect(undo(pane.controller)).toBe(true);
	expect(s.links.links(id)).toEqual([cut]);
	expect(JSON.stringify(s.pdfStore.strokes(id))).toBe(ink);
	expect(undo(pane.controller)).toBe(true);
	expect(ids(s.pdfStore.strokes(id))).toEqual(["a", "b"]);
	expect(tagAt(pane.controller, cut.id)).not.toBeNull();
});

it("F1: a missing note can be replaced from a surviving piece without losing the erased member", async () => {
	const { v, s, pane, id, cut } = await cutLinkedStroke();
	v.notes.delete(cut.target.path);
	vi.mocked(pickLinkTarget).mockResolvedValueOnce(noteFile("Note2.md"));
	await clickTag(pane, cut.id);
	expect(s.links.links(id)).toEqual([{ ...cut, target: { path: "Note2.md" } }]);
	expect(undo(pane.controller)).toBe(true);
	expect(s.links.links(id)).toEqual([cut]);
});

it("H1: redo after a peer links overlapping originals keeps the exact parent through reopen", async () => {
	const v = vault(), s = session(v), eraser = await openPane(s), editor = await openPane(s);
	const id = idOf(s, eraser);
	expect(idOf(s, editor)).toBe(id);
	const a = line("a", 100, 100, 60), b = { ...a, id: "b", color: "#ff0000" };
	for (const stroke of [a, b]) s.pdfStore.commit(id, stroke);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	contact(eraser.controller, [[130 * SCALE, 100 * SCALE]]);
	const cut = s.pdfStore.strokes(id);
	const pieces = (stroke: InkStroke) => ids(cut.filter(p => p.color === stroke.color));
	expect(pieces(a)).toHaveLength(2);
	expect(pieces(b)).toHaveLength(2);
	expect(undo(eraser.controller)).toBe(true);
	expect(s.pdfStore.strokes(id)).toEqual([a, b]);
	editor.controller.selectionPage = 1;
	editor.controller.selected = ["a"];
	expect(await pick(editor, "Note.md")).toBe("linked");
	editor.controller.selected = ["b"];
	expect(await pick(editor, "Note2.md")).toBe("linked");
	const groups = s.links.links(id);
	expect(groups.map(g => g.strokeIds)).toEqual([["a"], ["b"]]);
	const expected = [a, b].map((stroke, i) => ({ ...groups[i]!, strokeIds: [stroke.id, ...pieces(stroke)] }));
	expect(redo(eraser.controller)).toBe(true);
	expect(s.pdfStore.strokes(id)).toEqual(cut);
	expect(s.links.links(id), "each piece inherits only its own parent").toEqual(expected);
	expect(undo(editor.controller)).toBe(true);
	expect(s.links.links(id)).toEqual(expected.slice(0, 1));
	expect(redo(editor.controller)).toBe(true);
	expect(s.links.links(id)).toEqual(expected);
	await s.store.flush();
	expect(fileLinks(v, s, id)).toEqual(expected);
	const again = session(v);
	await again.pdfStore.ensureLoaded(id);
	expect(again.links.links(id)).toEqual(expected.map(g => ({ ...g, strokeIds: g.strokeIds.slice(1) })));
	expect(ids(again.pdfStore.strokes(id))).toEqual(ids(cut));
});

it("H1: undo and redo after the saved split is reloaded keep the restored parent linked", async () => {
	const { s, pane, id, cut } = await cutLinkedStroke();
	await s.store.flush();
	await s.pdfStore.reloadExternal(id);
	const pieces = cut.strokeIds.slice(1);
	expect(s.links.links(id)).toEqual([{ ...cut, strokeIds: pieces }]);
	expect(undo(pane.controller)).toBe(true);
	expect(ids(s.pdfStore.strokes(id))).toEqual(["a", "b"]);
	expect(s.links.links(id)[0]?.strokeIds, "the restored parent owns the same link").toContain("a");
	expect(tagAt(pane.controller, cut.id)).not.toBeNull();
	expect(redo(pane.controller)).toBe(true);
	expect(s.links.links(id)[0]?.strokeIds.slice().sort()).toEqual([...cut.strokeIds].sort());
});

it("H2: repairing a cut link preserves nested target data through undo, failed save, conflict and reopen", async () => {
	const v = vault(), s = session(v), pane = await openPane(s), id = idOf(s, pane);
	const target = { path: "Gone.md", future: { key: [7, { flag: true }] } };
	const source = { ...group("repair", "a"), target, other: ["unchanged"] };
	s.pdfStore.commit(id, line("a", 100, 100, 60));
	expect(s.pdfStore.setLinks(id, [source])).toBe(true);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	contact(pane.controller, [[130 * SCALE, 100 * SCALE]]);
	const pieces = ids(s.pdfStore.strokes(id));
	expect(pieces).toHaveLength(2);
	const cut = { ...source, strokeIds: ["a", ...pieces] };
	expect(s.links.links(id)).toEqual([cut]);
	await s.store.flush();
	const path = s.store.path(id), old = v.adapter.files.get(path)!;
	vi.mocked(pickLinkTarget).mockResolvedValueOnce(noteFile("Note2.md"));
	await clickTag(pane, source.id);
	const repaired = { ...cut, target: { ...target, path: "Note2.md" } };
	expect(s.links.links(id), "repair changes only the path").toEqual([repaired]);
	expect(undo(pane.controller)).toBe(true);
	expect(s.links.links(id)).toEqual([cut]);
	expect(redo(pane.controller)).toBe(true);
	expect(s.links.links(id)).toEqual([repaired]);
	v.adapter.failWriteTimes = 1;
	expect(await s.store.flushPage(id)).toBe(false);
	expect(v.adapter.files.get(path)).toBe(old);
	const peer = serializePage(paper(id, [line("peer", 90, 90)]));
	v.adapter.externalWrite(path, peer);
	const conflict = path.replace(/\.json$/, ".conflict-" + v.adapter.mtimes.get(path)! + ".json");
	expect(await s.store.flushPage(id)).toBe(true);
	const saved = v.adapter.files.get(path)!;
	expect(JSON.parse(saved)).toEqual({ ...JSON.parse(old), pdfLinks: [repaired] });
	const again = session(v);
	await again.pdfStore.ensureLoaded(id);
	expect(again.links.links(id)).toEqual([{ ...repaired, strokeIds: pieces }]);
	expect(again.pdfStore.strokes(id)).toEqual(parsePage(old, id).data.strokes);
	expect(v.adapter.files.get(path)).toBe(saved);
	expect(v.adapter.files.get(conflict)).toBe(peer);
});

it.each(["same", "missing", "wrong page", "cleared"])("H4: restart before a late link with the %s destination stroke", async state => {
	const v = vault(), s = session(v), root = {} as HTMLElement, kept = {} as HTMLElement;
	const path = "Paper.pdf", key = "handwriting-pdf-owed-leaves";
	const old = line("old", 20, 20), fresh = line("fresh", 40, 40), other = line("other", 60, 60);
	const found = paper(paperId, [old, fresh, other]);
	found.pdfPaths = [path, "Other.pdf"];
	for (const page of [found, paper(keptId, [old])]) {
		v.adapter.externalWrite(s.store.path(page.pageId), serializePage(page));
		await s.pdfStore.ensureLoaded(page.pageId);
	}
	const attach = (current: Session) => {
		current.plugin.pdfIds.set(root, paperId);
		current.plugin.pdfIds.set(kept, keptId);
		current.plugin.attachPdfPendingDeletes();
		current.plugin.pdfIds.delete(root);
	};
	v.local.set(key, JSON.stringify([{ id: paperId, from: keptId, path, had: ["old"] }]));
	attach(s);
	const late = group("late", "old", "fresh", "other");
	if (state === "cleared") expect(s.pdfStore.setLinks(paperId, [late])).toBe(true);
	const flush = s.store.flushPage.bind(s.store);
	vi.spyOn(s.store, "flushPage").mockImplementationOnce(async id => {
		const ok = await flush(id);
		s.plugin.pdfIds.set(root, paperId);
		return ok;
	});
	await s.plugin.pairedInkLeaves(paperId, path, keptId);
	expect(v.local.has(key)).toBe(true);
	expect(ids(s.pdfStore.strokes(keptId))).toEqual(["old", "fresh", "other"]);
	if (state === "cleared") expect(fileLinks(v, s, keptId)).toEqual([group("late", "fresh", "other")]);
	const win = group("win", "other");
	expect(s.pdfStore.setLinks(keptId, [win])).toBe(true);
	expect(s.pdfStore.setLinks(paperId, [late])).toBe(true);
	await s.store.flush();
	const target = s.store.path(keptId);
	if (state === "missing" || state === "wrong page") {
		const middle = state === "missing" ? [] : [{ ...fresh, page: 2 }];
		v.adapter.externalWrite(target, serializePage(paper(keptId, [old, ...middle, other], [win])));
	}
	const before = v.adapter.files.get(target)!;
	const next = session(v);
	for (const id of [paperId, keptId]) await next.pdfStore.ensureLoaded(id);
	attach(next);
	await next.plugin.pairedInkLeaves(paperId, path, keptId);
	await next.store.flush();
	expect(JSON.parse(v.adapter.files.get(target)!).strokes).toEqual(JSON.parse(before).strokes);
	if (state === "same" || state === "cleared") {
		expect(fileLinks(v, next, keptId)).toEqual(state === "cleared" ? [win] : [win, group("late", "fresh")]);
		expect(v.local.has(key)).toBe(false);
	} else {
		expect(v.local.has(key)).toBe(true);
		expect(v.adapter.files.get(target)).toBe(before);
		expect(JSON.parse(v.adapter.files.get(s.store.path(paperId))!).pdfPaths).toContain(path);
	}
});

it("H5: a kept file with no ink cannot send unreadable links during a move", async () => {
	const v = vault(), s = session(v), pane = await openPane(s);
	const id = idOf(s, pane), path = "Paper.pdf";
	const found = paper(id, [line("old", 20, 20)]);
	found.pdfPaths = [path, "Other.pdf"];
	v.adapter.externalWrite(s.store.path(id), serializePage(found));
	await s.pdfStore.reloadExternal(id);
	const opaque = { future: ["old"] };
	v.adapter.externalWrite(s.store.path(keptId), paperBytes(paper(keptId, []), opaque));
	v.local.set("handwriting-pdf-owed-leaves", JSON.stringify([{ id, from: keptId, path, had: ["old"] }]));
	s.plugin.attachPdfPendingDeletes();
	mutate(v);
	await s.plugin.onPdfModified(path);
	const now = idOf(s, pane);
	expect(now).not.toBe(id);
	await s.store.flush();
	expect(s.pdfStore.strokes(now)).toEqual([]);
	expect(s.pdfStore.carrySource(now)?.unknownTop.pdfLinks).toBeUndefined();
	expect(JSON.parse(v.adapter.files.get(s.store.path(keptId))!).pdfLinks).toEqual(opaque);
	const stroke = line("new", 100, 100);
	s.pdfStore.commit(now, stroke);
	expect(s.pdfStore.setLinks(now, [group("new-link", stroke.id)])).toBe(true);
});

it.each(["empty", "present", "added"])("H5: unreadable links in a closed carry with %s ink", async state => {
	const v = vault(), s = session(v), stroke = line("a", 20, 30);
	const opaque = { future: ["a"] };
	const source = paperBytes(paper(keptId, state === "empty" ? [] : [stroke]), opaque);
	const target = serializePage(paper(paperId, state === "present" ? [stroke] : []));
	v.adapter.externalWrite(s.store.path(keptId), source);
	v.adapter.externalWrite(s.store.path(paperId), target);
	await s.pdfStore.ensureLoaded(paperId);
	const carried = await s.plugin.carryFromOldContent(paperId, "Paper.pdf", paperId, () => true);
	await s.store.flush();
	expect(v.adapter.files.get(s.store.path(keptId))).toBe(source);
	const saved = v.adapter.files.get(s.store.path(paperId))!;
	if (state === "added") {
		expect(carried).toBe(true);
		expect(ids(JSON.parse(saved).strokes)).toEqual(["a"]);
		expect(JSON.parse(saved).pdfLinks).toEqual(opaque);
	} else {
		expect(saved).toBe(target);
		expect(carried).toBe(false);
	}
});

it("H3: retry carries a late link only for strokes delivered to this destination", async () => {
	const v = vault(), s = session(v), root = {} as HTMLElement, kept = {} as HTMLElement;
	const path = "Paper.pdf", key = "handwriting-pdf-owed-leaves";
	const old = line("old", 20, 20), fresh = line("fresh", 40, 40), other = line("other", 60, 60);
	const found = paper(paperId, [old, fresh, other]);
	found.pdfPaths = [path, "Other.pdf"];
	for (const page of [found, paper(keptId, [old])]) {
		v.adapter.externalWrite(s.store.path(page.pageId), serializePage(page));
		await s.pdfStore.ensureLoaded(page.pageId);
	}
	s.plugin.pdfIds.set(root, paperId);
	s.plugin.pdfIds.set(kept, keptId);
	v.local.set(key, JSON.stringify([{ id: paperId, from: keptId, path, had: ["old"] }]));
	s.plugin.attachPdfPendingDeletes();
	const leave = async () => {
		s.plugin.pdfIds.delete(root);
		await s.plugin.pairedInkLeaves(paperId, path, keptId);
	};
	const flush = s.store.flushPage.bind(s.store);
	vi.spyOn(s.store, "flushPage").mockImplementationOnce(async id => {
		const ok = await flush(id);
		s.plugin.pdfIds.set(root, paperId);
		return ok;
	});
	await leave();
	expect(v.local.has(key)).toBe(true);
	expect(ids(s.pdfStore.strokes(keptId))).toEqual(["old", "fresh", "other"]);
	expect(fileLinks(v, s, keptId)).toEqual([]);
	const win = group("win", "other");
	expect(s.pdfStore.setLinks(keptId, [win])).toBe(true);
	expect(s.pdfStore.setLinks(paperId, [group("late", "old", "fresh", "other")])).toBe(true);
	await s.store.flush();
	const ink = JSON.stringify(JSON.parse(v.adapter.files.get(s.store.path(keptId))!).strokes);
	await leave();
	expect(fileLinks(v, s, keptId), "no new ink, only the late link is owed").toEqual([win, group("late", "fresh")]);
	expect(JSON.stringify(JSON.parse(v.adapter.files.get(s.store.path(keptId))!).strokes)).toBe(ink);
	expect(v.local.has(key)).toBe(false);
});

it("H3: an owed stroke already present cannot bring opaque links on their own", async () => {
	const v = vault(), s = session(v), root = {} as HTMLElement;
	const path = "Paper.pdf", key = "handwriting-pdf-owed-leaves";
	const old = line("old", 20, 20), shared = line("shared", 40, 40);
	const found = paper(paperId, [old, shared]);
	found.pdfPaths = [path, "Other.pdf"];
	const opaque = { future: ["old"] };
	const kept = serializePage(paper(keptId, [shared]));
	v.adapter.externalWrite(s.store.path(paperId), paperBytes(found, opaque));
	v.adapter.externalWrite(s.store.path(keptId), kept);
	for (const id of [paperId, keptId]) await s.pdfStore.ensureLoaded(id);
	expect(s.pdfStore.carrySource(paperId)?.unknownTop.pdfLinks).toEqual(opaque);
	s.plugin.pdfIds.set(root, paperId);
	v.local.set(key, JSON.stringify([{ id: paperId, from: keptId, path, had: ["old"] }]));
	s.plugin.attachPdfPendingDeletes();
	s.plugin.pdfIds.delete(root);
	await s.plugin.pairedInkLeaves(paperId, path, keptId);
	await s.store.flush();
	expect(v.local.has(key)).toBe(false);
	expect(JSON.parse(v.adapter.files.get(s.store.path(keptId))!).pdfLinks, "opaque links cannot travel alone").toBeUndefined();
	expect(v.adapter.files.get(s.store.path(keptId))).toBe(kept);
	expect(JSON.parse(v.adapter.files.get(s.store.path(paperId))!).pdfLinks).toEqual(opaque);
});

it("M2: link steps retain four keys and an old step undoes and redoes", async () => {
	const s = session(vault()), pane = await openPane(s), id = idOf(s, pane);
	const a = line("a", 100, 100);
	s.pdfStore.commit(id, a);
	const history = pane.controller.history;
	const record = vi.spyOn(history, "record");
	const made = await linkStrokes(s, pane, [a]);
	const legacy = { type: "pdf-link" as const, path: id, before: [], after: [made] };
	expect(record.mock.calls.at(-1)?.[0]).toStrictEqual(legacy);
	history.clear();
	history.record(legacy);
	expect(undo(pane.controller)).toBe(true);
	expect(s.links.links(id)).toEqual([]);
	expect(redo(pane.controller)).toBe(true);
	expect(s.links.links(id)).toEqual([made]);
});

it("M3: eviction and a fork release unrelated removals without retiring a peer's undo", async () => {
	const s = session(vault()), pane = await openPane(s), peer = await openPane(s), id = idOf(s, pane);
	expect(idOf(s, peer)).toBe(id);
	const a = line("a", 100, 100), b = line("b", 100, 170, 60);
	s.pdfStore.commit(id, a);
	s.pdfStore.commit(id, b);
	const linked = await linkStrokes(s, peer, [a]);
	expect(peer.controller.deleteSelection()).toBe(true);
	const remove = (key: string) => {
		s.pdfStore.commit(id, line(key, 100, 250));
		pane.controller.selected = [key];
		pane.controller.selectionPage = 1;
		expect(pane.controller.deleteSelection()).toBe(true);
	};
	for (let i = 0; i <= 100; i++) remove("gone" + i);
	expect(pane.controller.history.depth.done).toBe(100);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	contact(pane.controller, [[130 * SCALE, 170 * SCALE]]);
	const abandoned = ids(s.pdfStore.strokes(id));
	expect(abandoned).toHaveLength(2);
	expect(undo(pane.controller)).toBe(true);
	remove("fork");
	expect(pane.controller.history.depth.undone).toBe(0);
	expect(s.pdfStore.linksFit(id, [linked])).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	expect(s.pdfStore.strokes(id)).toEqual([a, b]);
	expect(s.links.links(id)).toEqual([linked]);
	const stale = ["gone0", ...abandoned].filter(key => s.pdfStore.linksFit(id, [group("missing", key)]));
	expect(stale, "evicted strokes and discarded redo pieces cannot be linked").toEqual([]);
});

it("F2: undoing a split then linking the restored stroke leaves the new link undoable", async () => {
	const s = session(vault()), pane = await openPane(s), id = idOf(s, pane);
	const a = line("a", 100, 100, 60);
	s.pdfStore.commit(id, a);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	contact(pane.controller, [[130 * SCALE, 100 * SCALE]]);
	expect(s.pdfStore.strokes(id)).toHaveLength(2);
	expect(undo(pane.controller)).toBe(true);
	expect(s.pdfStore.strokes(id)).toEqual([a]);
	const made = await linkStrokes(s, pane, [a]);
	expect(made.strokeIds).toEqual(["a"]);
	expect(undo(pane.controller)).toBe(true);
	expect(s.links.links(id)).toEqual([]);
	expect(redo(pane.controller)).toBe(true);
	expect(s.links.links(id)).toEqual([made]);
	expect(s.pdfStore.strokes(id)).toEqual([a]);
});

it.each(["delete", "whole erase"])("F1: %s keeps undo membership without blocking another link", async mode => {
	const s = session(vault()), pane = await openPane(s), id = idOf(s, pane);
	const a = line("a", 100, 100), b = line("b", 100, 175);
	s.pdfStore.commit(id, a);
	s.pdfStore.commit(id, b);
	const first = await linkStrokes(s, pane, [a]);
	if (mode === "delete") {
		select(pane, [a]);
		expect(pane.controller.deleteSelection()).toBe(true);
	} else {
		setEraserWholeStrokes(true);
		setTipMode("eraser");
		contact(pane.controller, [[105 * SCALE, 100 * SCALE]]);
	}
	expect(ids(s.pdfStore.strokes(id))).toEqual(["b"]);
	const next = await linkStrokes(s, pane, [b], "Note2.md");
	expect(s.links.links(id)).toEqual([first, next]);
	expect(undo(pane.controller)).toBe(true);
	expect(undo(pane.controller)).toBe(true);
	expect(s.pdfStore.strokes(id)).toEqual([a, b]);
	expect(s.links.links(id)).toEqual([first]);
});

it.each(["restore", "reload", "adopt"])("F2: %s discards old pieces before the next link undo", async mode => {
	const { v, s, id, a, b, pane, cut } = await cutLinkedStroke();
	await s.store.flush();
	const page = paper(id, [a, b]);
	if (mode === "restore") {
		expect(s.pdfStore.restoreRevision(id, page)).toBe(true);
	} else {
		v.adapter.externalWrite(s.store.path(id), serializePage(page));
		if (mode === "reload") expect(await s.pdfStore.reloadExternal(id)).toBe(true);
		else expect((await s.pdfStore.adoptExternal(id, () => true)).outcome).toBe("adopted");
	}
	expect(ids(s.pdfStore.strokes(id))).toEqual(["a", "b"]);
	const made = await linkStrokes(s, pane, [a]);
	expect(undo(pane.controller)).toBe(true);
	expect(s.links.links(id)).toEqual([]);
	expect(s.pdfStore.linksFit(id, [cut])).toBe(false);
	expect(redo(pane.controller)).toBe(true);
	expect(s.links.links(id)).toEqual([made]);
});

it("F3: cutting two superimposed strokes keeps each pair of pieces on its own link", async () => {
	const v = vault(), s = session(v);
	const pane = await openPane(s), id = idOf(s, pane);
	const a = line("a", 100, 100, 60), b = line("b", 100, 100, 60);
	b.color = "#ff0000";
	s.pdfStore.commit(id, a);
	s.pdfStore.commit(id, b);
	expect(s.pdfStore.setLinks(id, [group("A", "a"), group("B", "b")])).toBe(true);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	contact(pane.controller, [[130 * SCALE, 100 * SCALE]]);
	const cut = s.pdfStore.strokes(id);
	const pieces = (stroke: InkStroke) => ids(cut.filter(p => p.color === stroke.color));
	expect(pieces(a)).toHaveLength(2);
	expect(pieces(b)).toHaveLength(2);
	const expected = [group("A", "a", ...pieces(a)), group("B", "b", ...pieces(b))];
	expect(s.links.links(id)).toEqual(expected);
	await s.store.flush();
	expect(fileLinks(v, s, id)).toEqual(expected);
	expect(undo(pane.controller)).toBe(true);
	expect(s.pdfStore.strokes(id)).toEqual([a, b]);
	expect(redo(pane.controller)).toBe(true);
	expect(s.pdfStore.strokes(id)).toEqual(cut);
	expect(s.links.links(id)).toEqual(expected);
});

it("B2: Delete, Ctrl+Z, Ctrl+Y leave the link whole; with the strokes back the tag is drawn, and after a reopen", async () => {
	const v = vault();
	const s = session(v);
	const pane = await openPane(s);
	const id = idOf(s, pane);
	const a = line("a", 100, 100);
	const b = line("b", 100, 130);
	s.pdfStore.commit(id, a);
	s.pdfStore.commit(id, b);
	const made = await linkStrokes(s, pane, [a, b]);
	select(pane, [a, b]);
	expect(pane.controller.deleteSelection(), "premise: Delete took the strokes").toBe(true);
	expect(ids(s.pdfStore.strokes(id))).toEqual([]);
	expect([...(linkIn(s, id, made.id)?.strokeIds ?? [])].sort(), "a Delete removes nothing from the link").toEqual(["a", "b"]);
	expect(tagAt(pane.controller, made.id), "no stroke present, no tag").toBeNull();
	expect(undo(pane.controller), "Ctrl+Z").toBe(true);
	expect(ids(s.pdfStore.strokes(id)).sort()).toEqual(["a", "b"]);
	expect([...(linkIn(s, id, made.id)?.strokeIds ?? [])].sort()).toEqual(["a", "b"]);
	expect(tagAt(pane.controller, made.id), "the strokes back, the tag back").not.toBeNull();
	expect(redo(pane.controller), "Ctrl+Y").toBe(true);
	expect(ids(s.pdfStore.strokes(id))).toEqual([]);
	expect([...(linkIn(s, id, made.id)?.strokeIds ?? [])].sort()).toEqual(["a", "b"]);
	expect(undo(pane.controller), "Ctrl+Z again").toBe(true);
	await s.store.flush();
	const again = session(v);
	const reopened = await openPane(again);
	expect(idOf(again, reopened)).toBe(id);
	expect([...(linkIn(again, id, made.id)?.strokeIds ?? [])].sort(), "after a reopen").toEqual(["a", "b"]);
	expect(tagAt(reopened.controller, made.id), "the tag after a reopen").not.toBeNull();
});

it("B2: link then Ctrl+Z: no link, none saved; Ctrl+Y brings it back; undone again, a reopen shows none", async () => {
	const v = vault();
	const s = session(v);
	const pane = await openPane(s);
	const id = idOf(s, pane);
	const a = line("a", 100, 100);
	s.pdfStore.commit(id, a);
	const made = await linkStrokes(s, pane, [a]);
	expect(undo(pane.controller), "Ctrl+Z takes the link").toBe(true);
	expect(linkIn(s, id, made.id), "no link after Ctrl+Z").toBeUndefined();
	expect(ids(s.pdfStore.strokes(id)), "the ink stays").toEqual(["a"]);
	await s.store.flush();
	expect(fileLinks(v, s, id).map((l) => l.id), "none saved").not.toContain(made.id);
	expect(redo(pane.controller), "Ctrl+Y").toBe(true);
	expect(linkIn(s, id, made.id)?.strokeIds, "Ctrl+Y puts it back").toEqual(["a"]);
	expect(undo(pane.controller)).toBe(true);
	await s.store.flush();
	const again = session(v);
	const reopened = await openPane(again);
	expect(again.links.links(idOf(again, reopened)), "a reopen shows no link").toEqual([]);
});

it("B2: link, partial erase, Z, Z, Y, Y: the link names b and both pieces of a", async () => {
	const v = vault();
	const s = session(v);
	const pane = await openPane(s);
	const id = idOf(s, pane);
	const a = line("a", 100, 100, 60);
	const b = line("b", 100, 130, 60);
	s.pdfStore.commit(id, a);
	s.pdfStore.commit(id, b);
	const made = await linkStrokes(s, pane, [a, b]);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	contact(pane.controller, [[130 * SCALE, 100 * SCALE]]);
	const pieces = ids(s.pdfStore.strokes(id)).filter((x) => x !== "b");
	expect(pieces, "premise: the erase cut a in two").toHaveLength(2);
	expect(pieces).not.toContain("a");
	expect(linkIn(s, id, made.id)?.strokeIds).toEqual(expect.arrayContaining(["b", ...pieces]));
	expect(undo(pane.controller), "Z: the erase").toBe(true);
	expect(ids(s.pdfStore.strokes(id)).sort()).toEqual(["a", "b"]);
	expect(undo(pane.controller), "Z: the link").toBe(true);
	expect(linkIn(s, id, made.id), "no link after the second Z").toBeUndefined();
	expect(redo(pane.controller), "Y: the link").toBe(true);
	expect(linkIn(s, id, made.id)?.strokeIds, "the link as it stood at its undo, grown ids included").toEqual(
		expect.arrayContaining(["a", "b", ...pieces]));
	expect(redo(pane.controller), "Y: the erase").toBe(true);
	expect(ids(s.pdfStore.strokes(id)).sort()).toEqual(["b", ...pieces].sort());
	expect(linkIn(s, id, made.id)?.strokeIds, "the link names b, a1, a2").toEqual(expect.arrayContaining(["b", ...pieces]));
	expect(tagAt(pane.controller, made.id)).not.toBeNull();
});

it("B1: one reticle erase sample at the crossing of two strokes in two links: a's pieces join A only, b's join B only, both tags drawn", async () => {
	const v = vault();
	const s = session(v);
	const pane = await openPane(s);
	const id = idOf(s, pane);
	const a = line("a", 100, 100, 60);
	const b = column("b", 130, 70, 60);
	s.pdfStore.commit(id, a);
	s.pdfStore.commit(id, b);
	const linkA = await linkStrokes(s, pane, [a]);
	const linkB = await linkStrokes(s, pane, [b]);
	expect(linkA.strokeIds, "premise: link A holds a only").toEqual(["a"]);
	expect(linkB.strokeIds, "premise: link B holds b only").toEqual(["b"]);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	contact(pane.controller, [[130 * SCALE, 100 * SCALE]]);
	const present = s.pdfStore.strokes(id);
	expect(ids(present), "premise: the sample cut a").not.toContain("a");
	expect(ids(present), "premise: the same sample cut b").not.toContain("b");
	const aPieces = ids(present.filter((p) => p.points.every((q) => q.y === 100)));
	const bPieces = ids(present.filter((p) => p.points.every((q) => q.x === 130)));
	expect(aPieces, "premise: a cut in two").toHaveLength(2);
	expect(bPieces, "premise: b cut in two").toHaveLength(2);
	expect(aPieces.length + bPieces.length, "premise: every piece is a's or b's").toBe(present.length);
	const inA = linkIn(s, id, linkA.id)?.strokeIds ?? [];
	const inB = linkIn(s, id, linkB.id)?.strokeIds ?? [];
	expect(inA, "link A names a and both pieces of a").toEqual(expect.arrayContaining(["a", ...aPieces]));
	expect(inB, "link B names b and both pieces of b").toEqual(expect.arrayContaining(["b", ...bPieces]));
	expect(inA.filter((x) => x === "b" || bPieces.includes(x)), "no piece of b in link A").toEqual([]);
	expect(inB.filter((x) => x === "a" || aPieces.includes(x)), "no piece of a in link B").toEqual([]);
	oneLinkPerStroke(s.links.links(id));
	expect(tagAt(pane.controller, linkA.id), "the tag of A is drawn").not.toBeNull();
	expect(tagAt(pane.controller, linkB.id), "the tag of B is drawn").not.toBeNull();
	await s.store.flush();
	const saved = fileLinks(v, s, id);
	expect(saved.find((l) => l.id === linkA.id)?.strokeIds, "the saved link A").toEqual(expect.arrayContaining(["a", ...aPieces]));
	expect(saved.find((l) => l.id === linkB.id)?.strokeIds, "the saved link B").toEqual(expect.arrayContaining(["b", ...bPieces]));
	oneLinkPerStroke(saved);
});

it("B2: link A {s1, s2}, then B {s2, s3}, Z: s2 back in A", async () => {
	const v = vault();
	const s = session(v);
	const pane = await openPane(s);
	const id = idOf(s, pane);
	const s1 = line("s1", 100, 100);
	const s2 = line("s2", 140, 100);
	const s3 = line("s3", 180, 100);
	for (const x of [s1, s2, s3]) s.pdfStore.commit(id, x);
	const linkA = await linkStrokes(s, pane, [s1, s2], "Note.md");
	contact(pane.controller, [[300 * SCALE, 300 * SCALE]]);
	const linkB = await linkStrokes(s, pane, [s2, s3], "Note2.md");
	expect([...(linkIn(s, id, linkB.id)?.strokeIds ?? [])].sort()).toEqual(["s2", "s3"]);
	expect(linkIn(s, id, linkA.id)?.strokeIds ?? [], "linking s2 into B moved it out of A").not.toContain("s2");
	oneLinkPerStroke(s.links.links(id));
	expect(undo(pane.controller), "Z: the link to B").toBe(true);
	expect(linkIn(s, id, linkB.id), "B is gone").toBeUndefined();
	expect([...(linkIn(s, id, linkA.id)?.strokeIds ?? [])].sort(), "s2 back in A").toEqual(["s1", "s2"]);
	oneLinkPerStroke(s.links.links(id));
});

it("B3: link while the ink is locked: refused, notice, zero link, zero write; the same when the lock lands with the picker open", async () => {
	const v = vault();
	const s = session(v);
	const pane = await openPane(s);
	const id = idOf(s, pane);
	const a = line("a", 100, 100);
	s.pdfStore.commit(id, a);
	await s.store.flush();
	select(pane, [a]);
	const choose = holdPicker();
	const asked = api(pane.controller).linkSelected();
	expect(asked, "the link is offered while the ink is ready").not.toBeNull();
	await vi.advanceTimersByTimeAsync(0);
	const path = s.store.path(id);
	v.adapter.externalWrite(path, "{ not json");
	await s.pdfStore.reloadExternal(id);
	expect(s.pdfStore.inkReady(id), "premise: the failed read locked the ink").toBe(false);
	expect(ids(s.pdfStore.strokes(id)), "premise: the ink stays on screen").toEqual(["a"]);
	shown.length = 0;
	choose(noteFile("Note.md"));
	expect(await asked!, "the choice is refused").toBe("refused");
	expect(shown, "said with the pen's not-ready line").toContain(NOT_READY);
	expect(s.links.links(id), "zero link").toEqual([]);
	await s.store.flush();
	expect(v.adapter.files.get(path), "zero write").toBe("{ not json");
	shown.length = 0;
	const calls = vi.mocked(pickLinkTarget).mock.calls.length;
	const again = api(pane.controller).linkSelected();
	const outcome = again === null ? null : await again;
	expect(outcome ?? "refused", "refused").toBe("refused");
	expect(shown, "said with the pen's not-ready line").toContain(NOT_READY);
	expect(vi.mocked(pickLinkTarget).mock.calls.length, "no picker").toBe(calls);
	expect(s.links.links(id), "zero link").toEqual([]);
	await s.store.flush();
	expect(v.adapter.files.get(path), "zero write").toBe("{ not json");
});

it("B3: another pane links other ink while the picker is open: ours is refused and theirs stays", async () => {
	const v = vault();
	const s = session(v);
	const one = await openPane(s);
	const two = await openPane(s);
	const id = idOf(s, one);
	expect(idOf(s, two), "premise: both panes show the same paper").toBe(id);
	const a = line("a", 100, 100);
	const b = line("b", 100, 130);
	s.pdfStore.commit(id, a);
	s.pdfStore.commit(id, b);
	await s.store.flush();
	select(one, [a]);
	const choose = holdPicker();
	const asked = api(one.controller).linkSelected();
	expect(asked, "the link is offered").not.toBeNull();
	await vi.advanceTimersByTimeAsync(0);
	const theirs = await linkStrokes(s, two, [b], "Theirs.md");
	expect(s.links.links(id), "premise: the other pane's link is made").toEqual([theirs]);
	expect(one.controller.selected, "premise: our selection is still a").toEqual(["a"]);
	choose(noteFile("Note.md"));
	expect(await asked!, "ours is refused").toBe("refused");
	expect(s.links.links(id), "theirs stays and ours is not made").toEqual([theirs]);
	await s.store.flush();
	expect(fileLinks(v, s, id), "and on disk").toEqual([theirs]);
});

it("B3: another device removes a link; after the poll the tag is gone and our next save does not write it back", async () => {
	const v = vault();
	const s = session(v);
	const pane = await openPane(s);
	const id = idOf(s, pane);
	const a = line("a", 100, 100);
	s.pdfStore.commit(id, a);
	const made = await linkStrokes(s, pane, [a]);
	await s.store.flush();
	const path = s.store.path(id);
	const theirs = JSON.parse(v.adapter.files.get(path)!);
	expect(theirs.pdfLinks?.map((l: PdfLink) => l.id), "premise: the link is saved").toContain(made.id);
	delete theirs.pdfLinks;
	v.adapter.externalWrite(path, JSON.stringify(theirs));
	await s.pdfStore.reloadExternal(id);
	expect(linkIn(s, id, made.id), "the poll took the link away").toBeUndefined();
	expect(tagAt(pane.controller, made.id), "no tag").toBeNull();
	s.pdfStore.commit(id, line("b", 100, 160));
	await s.store.flush();
	expect(fileLinks(v, s, id).map((l) => l.id), "our next save does not write it back").not.toContain(made.id);
});

it("B4: the bytes change while the pane is open: the new id's ink file holds the link the old file held", async () => {
	const v = vault();
	const first = session(v);
	const opened = await openPane(first);
	const oldId = idOf(first, opened);
	const s0 = line("s0", 100, 100);
	first.pdfStore.commit(oldId, s0);
	const made = await linkStrokes(first, opened, [s0]);
	await first.store.flush();
	const s = session(v);
	const pane = await openPane(s);
	expect(idOf(s, pane)).toBe(oldId);
	expect(linkIn(s, oldId, made.id)?.strokeIds, "premise: the file's link is read").toEqual(["s0"]);
	mutate(v);
	await s.plugin.onPdfModified("Paper.pdf");
	const now = idOf(s, pane);
	expect(now, "new bytes, new ink file").not.toBe(oldId);
	await s.store.flush();
	expect(linkIn(s, now, made.id)?.strokeIds, "the new record holds the link").toEqual(["s0"]);
	expect(fileLinks(v, s, now).find((l) => l.id === made.id)?.strokeIds, "the new id's file holds the link").toEqual(["s0"]);
});

it("B4: a link made under the new id first keeps both: a busy pane's later carry still brings the old file's new link", async () => {
	const v = vault();
	const s = session(v);
	const one = await openPane(s);
	const two = await openPane(s);
	const oldId = idOf(s, one);
	const s0 = line("s0", 100, 100);
	s.pdfStore.commit(oldId, s0);
	const linkOld = await linkStrokes(s, one, [s0], "Note.md");
	await s.store.flush();
	setTipMode("nib");
	pen(two.controller).penDown(at(200, 400), penEv(TIP));
	pen(two.controller).penRaw([at(230, 400)], penEv(TIP));
	pen(two.controller).penRaw([at(260, 400)], penEv(TIP));
	mutate(v);
	await s.plugin.onPdfModified("Paper.pdf");
	const now = idOf(s, one);
	expect(now).not.toBe(oldId);
	expect(idOf(s, two), "precondition: the busy pane is left on the old id").toBe(oldId);
	await s.store.flush();
	expect(linkIn(s, now, linkOld.id)?.strokeIds, "precondition: the first carry brought the link").toEqual(["s0"]);
	const fresh = line("fresh", 100, 160);
	s.pdfStore.commit(now, fresh);
	const linkNew = await linkStrokes(s, one, [fresh], "Note2.md");
	pen(two.controller).penUp(penEv(TIP));
	const during = s.pdfStore.strokes(oldId).find((x) => x.id !== "s0");
	expect(during, "precondition: the busy pane's stroke is on the old id").toBeDefined();
	const linkDuring = await linkStrokes(s, two, [during!], "Note3.md");
	await catchUp(s, two, now);
	const held = s.links.links(now);
	expect(held.find((l) => l.id === linkOld.id)?.strokeIds).toEqual(["s0"]);
	expect(held.find((l) => l.id === linkNew.id)?.strokeIds, "the new id's own link is kept").toEqual(["fresh"]);
	expect(held.find((l) => l.id === linkDuring.id)?.strokeIds, "and the later carry's link arrives").toEqual([during!.id]);
	const saved = fileLinks(v, s, now).map((l) => l.id);
	expect(saved).toEqual(expect.arrayContaining([linkOld.id, linkNew.id, linkDuring.id]));
	oneLinkPerStroke(held);
});

it("B4: the strokes given by an earlier carry, the old file then holding a link over them: after the next carry the new record holds the link", async () => {
	const v = vault();
	const s = session(v);
	const one = await openPane(s);
	const two = await openPane(s);
	const oldId = idOf(s, one);
	const s0 = line("s0", 100, 100);
	s.pdfStore.commit(oldId, s0);
	await s.store.flush();
	setTipMode("lasso");
	pen(two.controller).penDown(at(500, 700), penEv(TIP));
	pen(two.controller).penRaw([at(540, 700)], penEv(TIP));
	mutate(v);
	await s.plugin.onPdfModified("Paper.pdf");
	const now = idOf(s, one);
	expect(now).not.toBe(oldId);
	expect(idOf(s, two), "precondition: the busy pane is left on the old id").toBe(oldId);
	await s.store.flush();
	expect(ids(s.pdfStore.strokes(now)), "precondition: the first carry gave s0").toEqual(["s0"]);
	expect(s.links.links(now), "precondition: no link yet").toEqual([]);
	pen(two.controller).penUp(penEv(TIP));
	const made = await linkStrokes(s, two, [s0]);
	await catchUp(s, two, now);
	expect(ids(s.pdfStore.strokes(now)), "no stroke added by the second carry").toEqual(["s0"]);
	expect(linkIn(s, now, made.id)?.strokeIds, "the new record holds the link").toEqual(["s0"]);
	expect(fileLinks(v, s, now).find((l) => l.id === made.id)?.strokeIds, "and its file").toEqual(["s0"]);
});

it("B4: open, link, change the bytes while the pane stays open: the new id's file holds the link and the tag opens the note", async () => {
	const v = vault();
	const s = session(v);
	const pane = await openPane(s);
	const oldId = idOf(s, pane);
	const s0 = line("s0", 100, 100);
	s.pdfStore.commit(oldId, s0);
	await s.store.flush();
	await s.pdfStore.reloadExternal(oldId);
	const made = await linkStrokes(s, pane, [s0], "Note2.md");
	await s.store.flush();
	mutate(v);
	await s.plugin.onPdfModified("Paper.pdf");
	const now = idOf(s, pane);
	expect(now, "new bytes, new ink file").not.toBe(oldId);
	await s.store.flush();
	expect(fileLinks(v, s, now).find((l) => l.id === made.id)?.strokeIds, "the new id's file holds the link").toEqual(["s0"]);
	setMouseInk(false);
	await clickTag(pane, made.id);
	expect(s.app.workspace.openLinkText, "the tag opens the note").toHaveBeenCalledWith("Note2.md", "Paper.pdf", false);
});

it("B4: carryLinksInto while the new record's read is out writes nothing; the read lands; a later carry makes the link", async () => {
	const v = vault();
	const s = session(v);
	const now = "pdf-0123456789abcdef";
	const s1 = line("s1", 100, 100);
	const own: PageData = { ...emptyPage(now), surface: "pdf", coordSpace: "page-css@1", pdfPaths: ["Paper.pdf"], strokes: [s1] } as PageData;
	const path = s.store.path(now);
	v.adapter.externalWrite(path, serializePage(own));
	const ownBytes = v.adapter.files.get(path);
	const link: PdfLink = { id: "link-1", page: 1, strokeIds: ["s1"], target: { path: "Note.md" } };
	const from = { ...emptyPage("pdf-fedcba9876543210"), surface: "pdf", strokes: [s1], pdfLinks: [link] } as unknown as PageData;
	let release: () => void = () => {};
	const gate = new Promise<void>((r) => (release = r));
	const load = s.store.load.bind(s.store);
	vi.spyOn(s.store, "load").mockImplementation(async (id: string, options?: { restore?: boolean }) => {
		if (id === now) await gate;
		return load(id, options);
	});
	const loading = s.pdfStore.ensureLoaded(now);
	await vi.advanceTimersByTimeAsync(0);
	expect(s.pdfStore.inkReady(now), "precondition: the read is out").toBe(false);
	const writes = v.adapter.writeAttempts;
	expect(s.links.carryLinksInto(now, from), "refused while the read is out").toBe(false);
	await s.store.flush();
	expect(v.adapter.writeAttempts, "writes nothing").toBe(writes);
	expect(s.links.links(now)).toEqual([]);
	release();
	await loading;
	await s.store.flush();
	expect(s.pdfStore.inkReady(now), "the read landed").toBe(true);
	expect(ids(s.pdfStore.strokes(now))).toEqual(["s1"]);
	expect(s.links.links(now), "the refused carry left nothing").toEqual([]);
	expect(v.adapter.files.get(path), "nothing written").toBe(ownBytes);
	expect(s.links.carryLinksInto(now, from), "a later carry, the record ready").toBe(true);
	expect(linkIn(s, now, "link-1")?.strokeIds).toEqual(["s1"]);
	await s.store.flush();
	expect(fileLinks(v, s, now).find((l) => l.id === "link-1")?.strokeIds, "the link is saved").toEqual(["s1"]);
});

it("B4: no ink file at open, draw, link, change the bytes while open: no throw, the new id's file holds the strokes and the link", async () => {
	const v = vault();
	const s = session(v);
	const pane = await openPane(s);
	const oldId = idOf(s, pane);
	expect(v.adapter.files.has(s.store.path(oldId)), "precondition: no ink file at open").toBe(false);
	expect(s.pdfStore.carrySource(oldId), "precondition: no file was read").toBeNull();
	const s0 = line("s0", 100, 100);
	s.pdfStore.commit(oldId, s0);
	const made = await linkStrokes(s, pane, [s0]);
	mutate(v);
	await expect(s.plugin.onPdfModified("Paper.pdf"), "no throw").resolves.toBeUndefined();
	const now = idOf(s, pane);
	expect(now, "new bytes, new ink file").not.toBe(oldId);
	await s.store.flush();
	const written = JSON.parse(v.adapter.files.get(s.store.path(now))!);
	expect(ids(written.strokes), "the new id's file holds the strokes").toEqual(["s0"]);
	expect(fileLinks(v, s, now).find((l) => l.id === made.id)?.strokeIds, "and the link").toEqual(["s0"]);
});

it("B4: a link re-linked in the new file is not brought back by a busy pane's later carry; a carried link loses the strokes the new record's link holds", async () => {
	{
		const v = vault();
		const s = session(v);
		const one = await openPane(s);
		const two = await openPane(s);
		const oldId = idOf(s, one);
		const s1 = line("s1", 100, 100);
		const s2 = line("s2", 140, 100);
		s.pdfStore.commit(oldId, s1);
		s.pdfStore.commit(oldId, s2);
		const linkA = await linkStrokes(s, one, [s1, s2], "Note.md");
		await s.store.flush();
		setTipMode("lasso");
		pen(two.controller).penDown(at(500, 700), penEv(TIP));
		pen(two.controller).penRaw([at(540, 700)], penEv(TIP));
		mutate(v);
		await s.plugin.onPdfModified("Paper.pdf");
		const now = idOf(s, one);
		expect(now).not.toBe(oldId);
		expect(idOf(s, two), "precondition: the busy pane is left on the old id").toBe(oldId);
		await s.store.flush();
		expect([...(linkIn(s, now, linkA.id)?.strokeIds ?? [])].sort(), "precondition: A was carried").toEqual(["s1", "s2"]);
		const linkB = await linkStrokes(s, one, [s1, s2], "Note2.md");
		pen(two.controller).penUp(penEv(TIP));
		await catchUp(s, two, now);
		const held = s.links.links(now);
		expect([...(held.find((l) => l.id === linkB.id)?.strokeIds ?? [])].sort(), "B holds the strokes").toEqual(["s1", "s2"]);
		const a = held.find((l) => l.id === linkA.id);
		expect(a?.strokeIds ?? [], "A does not come back over s1").not.toContain("s1");
		expect(a?.strokeIds ?? [], "A does not come back over s2").not.toContain("s2");
		oneLinkPerStroke(held);
		oneLinkPerStroke(fileLinks(v, s, now));
	}
	{
		const v = vault();
		const s = session(v);
		const one = await openPane(s);
		const two = await openPane(s);
		const oldId = idOf(s, one);
		const s1 = line("s1", 100, 100);
		s.pdfStore.commit(oldId, s1);
		await s.store.flush();
		setTipMode("nib");
		pen(two.controller).penDown(at(280, 200), penEv(TIP));
		pen(two.controller).penRaw([at(295, 200)], penEv(TIP));
		pen(two.controller).penRaw([at(310, 200)], penEv(TIP));
		mutate(v);
		await s.plugin.onPdfModified("Paper.pdf");
		const now = idOf(s, one);
		expect(now).not.toBe(oldId);
		expect(idOf(s, two), "precondition: the busy pane is left on the old id").toBe(oldId);
		await s.store.flush();
		const linkC = await linkStrokes(s, one, [s1], "Note3.md");
		pen(two.controller).penUp(penEv(TIP));
		const s2 = s.pdfStore.strokes(oldId).find((x) => x.id !== "s1");
		expect(s2, "precondition: s2 is on the old id").toBeDefined();
		const linkA = await linkStrokes(s, two, [s1, s2!], "Note.md");
		expect([...linkA.strokeIds].sort(), "precondition: A {s1, s2} on the old id").toEqual(["s1", s2!.id].sort());
		await catchUp(s, two, now);
		const held = s.links.links(now);
		expect(held.find((l) => l.id === linkC.id)?.strokeIds, "C keeps s1").toEqual(["s1"]);
		expect(held.find((l) => l.id === linkA.id)?.strokeIds, "A arrives with s2 only").toEqual([s2!.id]);
		oneLinkPerStroke(held);
		const saved = fileLinks(v, s, now);
		expect(saved.find((l) => l.id === linkC.id)?.strokeIds).toEqual(["s1"]);
		expect(saved.find((l) => l.id === linkA.id)?.strokeIds).toEqual([s2!.id]);
		oneLinkPerStroke(saved);
	}
});

it("B5: a dangling id: no tag, no throw, no write by the read; a round trip writes the key once", async () => {
	const v = vault();
	const scratch = session(v);
	const id = idOf(scratch, await openPane(scratch));
	const s1 = line("s1", 100, 100);
	const page = { ...emptyPage(id), surface: "pdf", coordSpace: "page-css@1", pdfPaths: ["Paper.pdf"], strokes: [s1] } as PageData;
	const json = JSON.parse(serializePage(page));
	json.pdfLinks = [
		{ id: "link-dead", page: 1, strokeIds: ["gone"], target: { path: "Note.md" } },
		{ id: "link-live", page: 1, strokeIds: ["s1", "gone-too"], target: { path: "Note2.md" } },
	];
	const seeded = JSON.stringify(json);
	const s = session(v);
	const path = s.store.path(id);
	v.adapter.externalWrite(path, seeded);
	const writes = v.adapter.writeAttempts;
	const pane = await openPane(s);
	expect(idOf(s, pane)).toBe(id);
	await s.store.flush();
	expect(ids(s.pdfStore.strokes(id)), "the ink is read").toEqual(["s1"]);
	expect(linkIn(s, id, "link-dead"), "a link with no stroke present is dropped in memory").toBeUndefined();
	expect(linkIn(s, id, "link-live")?.strokeIds, "a dead id is dropped in memory").toEqual(["s1"]);
	expect(tagAt(pane.controller, "link-dead"), "no tag").toBeNull();
	expect(tagAt(pane.controller, "link-live"), "the live link's tag").not.toBeNull();
	expect(v.adapter.files.get(path), "no write by the read").toBe(seeded);
	expect(v.adapter.writeAttempts, "no write by the read").toBe(writes);
	s.pdfStore.commit(id, line("s2", 100, 160));
	await s.store.flush();
	const text = v.adapter.files.get(path)!;
	const count = (t: string) => t.split('"pdfLinks"').length - 1;
	expect(count(text), "the save writes the key once").toBe(1);
	const parsed = parsePage(text, id).data as PageData & { pdfLinks?: PdfLink[] };
	expect(parsed.pdfLinks?.find((l) => l.id === "link-live")?.strokeIds, "parsed as a known key").toEqual(
		expect.arrayContaining(["s1"]));
	expect(Object.keys(parsed.unknownTop), "not kept as an unknown key").not.toContain("pdfLinks");
	expect(count(serializePage(parsed)), "a round trip writes the key once").toBe(1);
});

async function linkedPaper(v: Vault, target: string) {
	const s = session(v);
	const pane = await openPane(s);
	const id = idOf(s, pane);
	const s1 = line("s1", 100, 100);
	s.pdfStore.commit(id, s1);
	const made = await linkStrokes(s, pane, [s1], target);
	expect(made.target.path).toBe(target);
	await s.store.flush();
	return { s, pane, id, made };
}

async function settingsSaved(s: Session) {
	await vi.advanceTimersByTimeAsync(5000);
	await s.plugin.flushSettings();
	await (s.plugin.settingsWriting ?? Promise.resolve());
}

it("B12: a note renamed in the app: the tag opens it at its new path, and the ink bytes are unchanged", async () => {
	const v = vault();
	v.notes.add("Notes/A.md");
	const { s, pane, id, made } = await linkedPaper(v, "Notes/A.md");
	const before = v.adapter.files.get(s.store.path(id));
	await s.renameNote("Notes/A.md", "Notes/B.md");
	expect(s.plugin.settings.linkRenames, "the rename is in the ledger").toEqual([["Notes/A.md", "Notes/B.md"]]);
	await settingsSaved(s);
	await s.store.flush();
	await clickTag(pane, made.id);
	expect(s.app.workspace.openLinkText).toHaveBeenCalledWith("Notes/B.md", "Paper.pdf", false);
	expect(v.adapter.files.get(s.store.path(id)), "the ink bytes are unchanged").toBe(before);
});

it("B12: a note renamed, then a restart: the tag opens it", async () => {
	const v = vault();
	v.notes.add("Notes/A.md");
	const { s, made } = await linkedPaper(v, "Notes/A.md");
	await s.renameNote("Notes/A.md", "Notes/B.md");
	await settingsSaved(s);
	expect(v.data.current?.linkRenames, "the ledger reached data.json").toEqual([["Notes/A.md", "Notes/B.md"]]);
	const again = session(v);
	const pane = await openPane(again);
	await clickTag(pane, made.id);
	expect(again.app.workspace.openLinkText).toHaveBeenCalledWith("Notes/B.md", "Paper.pdf", false);
});

it("B12: a chain A -> B -> C: the tag opens C", async () => {
	const v = vault();
	v.notes.add("Notes/A.md");
	const { s, pane, made } = await linkedPaper(v, "Notes/A.md");
	await s.renameNote("Notes/A.md", "Notes/B.md");
	await s.renameNote("Notes/B.md", "Notes/C.md");
	await clickTag(pane, made.id);
	expect(s.app.workspace.openLinkText).toHaveBeenCalledWith("Notes/C.md", "Paper.pdf", false);
});

it("B12: a cycle A -> B -> A, the note then gone: no hang, a notice and the picker", async () => {
	const v = vault();
	v.notes.add("Notes/A.md");
	const { s, pane, made } = await linkedPaper(v, "Notes/A.md");
	await s.renameNote("Notes/A.md", "Notes/B.md");
	await s.renameNote("Notes/B.md", "Notes/A.md");
	v.notes.delete("Notes/A.md");
	expect(s.plugin.settings.linkRenames).toEqual([["Notes/A.md", "Notes/B.md"], ["Notes/B.md", "Notes/A.md"]]);
	shown.length = 0;
	vi.mocked(pickLinkTarget).mockResolvedValueOnce(null);
	const calls = vi.mocked(pickLinkTarget).mock.calls.length;
	await clickTag(pane, made.id);
	expect(s.app.workspace.openLinkText, "nothing opens").not.toHaveBeenCalled();
	expect(shown.length, "a notice").toBeGreaterThan(0);
	expect(vi.mocked(pickLinkTarget).mock.calls.length, "the picker, to link again").toBe(calls + 1);
});

it("B12: a note created again at the old path: the old path opens", async () => {
	const v = vault();
	v.notes.add("Notes/A.md");
	const { s, pane, made } = await linkedPaper(v, "Notes/A.md");
	await s.renameNote("Notes/A.md", "Notes/B.md");
	v.notes.add("Notes/A.md");
	await clickTag(pane, made.id);
	expect(s.app.workspace.openLinkText).toHaveBeenCalledWith("Notes/A.md", "Paper.pdf", false);
	expect(s.app.workspace.openLinkText).not.toHaveBeenCalledWith("Notes/B.md", expect.anything(), expect.anything());
});

it("B12: the target gone: a notice and the picker", async () => {
	const v = vault();
	v.notes.add("Notes/A.md");
	const { s, pane, made } = await linkedPaper(v, "Notes/A.md");
	v.notes.delete("Notes/A.md");
	shown.length = 0;
	vi.mocked(pickLinkTarget).mockResolvedValueOnce(null);
	const calls = vi.mocked(pickLinkTarget).mock.calls.length;
	await clickTag(pane, made.id);
	expect(s.app.workspace.openLinkText, "nothing opens").not.toHaveBeenCalled();
	expect(shown.length, "a notice").toBeGreaterThan(0);
	expect(vi.mocked(pickLinkTarget).mock.calls.length, "the picker, to link again").toBe(calls + 1);
});

it("B12: two notes with one basename: the tag opens the right one, renamed too", async () => {
	const v = vault();
	v.notes.add("One/Plan.md");
	v.notes.add("Two/Plan.md");
	const { s, pane, made } = await linkedPaper(v, "Two/Plan.md");
	await clickTag(pane, made.id);
	expect(s.app.workspace.openLinkText).toHaveBeenLastCalledWith("Two/Plan.md", "Paper.pdf", false);
	await s.renameNote("Two/Plan.md", "Three/Plan.md");
	await clickTag(pane, made.id);
	expect(s.app.workspace.openLinkText).toHaveBeenLastCalledWith("Three/Plan.md", "Paper.pdf", false);
	expect(s.app.workspace.openLinkText).not.toHaveBeenCalledWith("One/Plan.md", expect.anything(), expect.anything());
});

const paperId = "pdf-0123456789abcdef";
const keptId = "pdf-fedcba9876543210";
const group = (id: string, ...strokeIds: string[]): PdfLink => ({ id, page: 1, strokeIds, target: { path: "Note.md" } });
function paper(id: string, strokes: InkStroke[], pdfLinks?: PdfLink[]): PageData & { pdfLinks?: PdfLink[] } {
	return {
		...emptyPage(id), surface: "pdf", coordSpace: "page-css@1", pdfPaths: ["Paper.pdf"], strokes,
		...(pdfLinks ? { pdfLinks } : {}),
	};
}

function paperBytes(page: PageData, links: unknown): string {
	const raw = JSON.parse(serializePage(page));
	raw.pdfLinks = links;
	return JSON.stringify(raw);
}

async function loadedPaper(links: unknown) {
	const v = vault(), s = session(v);
	const path = s.store.path(paperId);
	const ink = line("a", 20, 30);
	const page = paper(paperId, [ink]);
	const bytes = paperBytes(page, links);
	v.adapter.externalWrite(path, bytes);
	await s.pdfStore.ensureLoaded(paperId);
	expect(s.pdfStore.inkReady(paperId)).toBe(true);
	return { v, s, path, ink, page, bytes };
}

const storageRows: Array<[string, () => Promise<void>]> = [
	["decode a whole PDF list and retain unknown link and target fields", async () => {
		const link = { ...group("live", "a"), future: [1, { n: 2 }], target: { path: "Note.md", future: true } };
		const page = paper(paperId, [line("a", 10, 20)]);
		const read = parsePage(paperBytes(page, [link]), paperId).data as PageData & { pdfLinks?: PdfLink[] };
		expect(read.pdfLinks, "decoded PDF list").toEqual([link]);
		expect(Object.hasOwn(read.unknownTop, "pdfLinks")).toBe(false);
		expect(JSON.parse(serializePage(read)).pdfLinks).toEqual([link]);
	}],
	["normal and sliced saves agree and leave old ink bytes alone", async () => {
		const link = group("live", "a");
		const page = paper(paperId, [line("a", 10, 20)]);
		const old = serializePage(page);
		const next = { ...page, pdfLinks: [link] };
		const saved = serializePage(next);
		expect(JSON.parse(saved).pdfLinks, "known key written").toEqual([link]);
		expect(await serializePageSliced(next, () => Promise.resolve())).toBe(saved);
		const { pdfLinks, ...rest } = JSON.parse(saved);
		expect(pdfLinks).toHaveLength(1);
		expect(JSON.stringify(rest)).toBe(old);
		expect(serializePage(parsePage(old, paperId).data)).toBe(old);
	}],
	["mixed and foreign fields remain opaque on disk and reject an incoming link", async () => {
		const a = group("good", "a");
		for (const raw of [[a, { newer: true }], [a, group("other", "a")], [a, group("good", "b")], null, { v: 2 }]) {
			const { s, v, path, page, bytes } = await loadedPaper(raw);
			const parsed = parsePage(bytes, paperId).data;
			expect(parsed.unknownTop.pdfLinks).toEqual(raw);
			expect(JSON.parse(serializePage(parsed)).pdfLinks).toEqual(raw);
			const extra = line("b", 100, 120);
			expect(s.pdfStore.carryInto(paperId, [extra], paper(keptId, [extra], [group("new", "b")])), "refuse opaque target").toBe(false);
			await s.store.flush();
			expect(v.adapter.files.get(path)).toBe(bytes);
			expect(ids(s.pdfStore.strokes(paperId))).toEqual(["a"]);
			const other = parsePage(paperBytes({ ...page, surface: "inline" }, [a]), paperId).data;
			expect(other.unknownTop.pdfLinks).toEqual([a]);
		}
	}],
	["first read removes dangling membership without writing", async () => {
		const { s, v, path, bytes } = await loadedPaper([group("live", "a", "gone"), group("dead", "absent")]);
		const source = s.pdfStore.carrySource(paperId) as PageData & { pdfLinks?: PdfLink[] };
		expect(source.pdfLinks, "live list after read").toEqual([group("live", "a")]);
		await s.store.flush();
		expect(v.adapter.files.get(path)).toBe(bytes);
		expect(v.adapter.writeAttempts).toBe(0);
	}],
	["restoring a cleared revision never revives the last link on save, carry or reopen", async () => {
		const { v, s, page } = await loadedPaper([group("old", "a")]);
		expect(s.pdfStore.restoreRevision(paperId, { ...page })).toBe(true);
		s.pdfStore.save(paperId);
		await s.store.flush();
		expect(fileLinks(v, s, paperId), "cleared list on disk").toEqual([]);
		expect(JSON.parse(serializePage(s.pdfStore.carrySource(paperId)!)).pdfLinks ?? []).toEqual([]);
		const again = session(v);
		await again.pdfStore.ensureLoaded(paperId);
		expect(again.links.links(paperId)).toEqual([]);
	}],
	...(["reload", "adopt"] as const).map((mode): [string, () => Promise<void>] => [
		mode + " a link-only deletion and write no stale link", async () => {
			const { s, v, page, path } = await loadedPaper([group("old", "a")]);
			v.adapter.externalWrite(path, serializePage(page));
			const changed = mode === "reload" ? await s.pdfStore.reloadExternal(paperId) :
				await s.pdfStore.adoptExternal(paperId, () => true).then((r) => r.outcome === "adopted" && r.changed);
			expect(changed, "link-only change repaints").toBe(true);
			s.pdfStore.save(paperId);
			await s.store.flush();
			expect(fileLinks(v, s, paperId)).toEqual([]);
			expect(ids(s.pdfStore.strokes(paperId))).toEqual(["a"]);
		},
	]),
	["carry merges by link and stroke, destination wins both clashes", async () => {
		const win = group("win", "a");
		const { s, v } = await loadedPaper([win]);
		const added = [line("b", 60, 60), line("c", 80, 80)];
		const from = paper(keptId, added, [group("win", "c"), group("incoming", "a", "b", "absent")]);
		expect(s.pdfStore.carryInto(paperId, added, from)).toBe(true);
		await s.store.flush();
		expect(fileLinks(v, s, paperId), "keep the destination and only free placed ids").toEqual([win, group("incoming", "b")]);
		expect(ids(s.pdfStore.strokes(paperId))).toEqual(["a", "b", "c"]);
	}],
	["a busy pane carries a new link over an already delivered stroke", async () => {
		const v = vault(), s = session(v);
		const one = await openPane(s), two = await openPane(s);
		const old = idOf(s, one), stroke = line("a", 100, 100);
		s.pdfStore.commit(old, stroke);
		await s.store.flush();
		setTipMode("lasso");
		pen(two.controller).penDown(at(500, 700), penEv(TIP));
		pen(two.controller).penRaw([at(540, 700)], penEv(TIP));
		mutate(v);
		await s.plugin.onPdfModified("Paper.pdf");
		const now = idOf(s, one);
		expect(now).not.toBe(old);
		expect(idOf(s, two)).toBe(old);
		expect(ids(s.pdfStore.strokes(now))).toEqual(["a"]);
		pen(two.controller).penUp(penEv(TIP));
		const link = group("late", "a");
		expect(s.pdfStore.restoreRevision(old, paper(old, [stroke], [link]))).toBe(true);
		await catchUp(s, two, now);
		expect(fileLinks(v, s, now), "link without another stroke").toEqual([link]);
		expect(ids(s.pdfStore.strokes(now))).toEqual(["a"]);
	}],
	["F6: an owed leave with no new strokes cannot copy the found file's unreadable links", async () => {
		const v = vault(), s = session(v), pane = await openPane(s);
		const id = idOf(s, pane), path = "Paper.pdf";
		const found = paper(id, [line("old", 20, 20)]);
		found.pdfPaths = [path, "Other.pdf"];
		const opaque = { future: ["old"] };
		const kept = paper(keptId, [line("kept", 40, 40)]);
		v.adapter.externalWrite(s.store.path(id), paperBytes(found, opaque));
		await s.pdfStore.reloadExternal(id);
		expect(s.pdfStore.carrySource(id)?.unknownTop.pdfLinks).toEqual(opaque);
		v.adapter.externalWrite(s.store.path(keptId), serializePage(kept));
		v.local.set("handwriting-pdf-owed-leaves", JSON.stringify([{ id, from: keptId, path, had: ["old"] }]));
		s.plugin.attachPdfPendingDeletes();
		mutate(v);
		await s.plugin.onPdfModified(path);
		const now = idOf(s, pane);
		expect(now).not.toBe(id);
		await s.store.flush();
		expect(ids(s.pdfStore.strokes(now))).toEqual(["kept"]);
		expect(JSON.parse(v.adapter.files.get(s.store.path(now))!).pdfLinks).toBeUndefined();
		expect(s.pdfStore.inkReady(now)).toBe(true);
		expect(s.pdfStore.setLinks(now, [group("new", "kept")])).toBe(true);
	}],
	["owed leave takes only its own new strokes and respects the destination link", async () => {
		const v = vault(), s = session(v);
		const path = "Paper.pdf", key = "handwriting-pdf-owed-leaves";
		const old = line("old", 20, 20), clash = line("clash", 40, 40), fresh = line("fresh", 60, 60);
		const win = group("win", "clash"), incoming = group("in", "old", "clash", "fresh");
		for (const id of [paperId, keptId]) {
			const found = id === paperId;
			const page = paper(id, found ? [old, clash, fresh] : [old, clash]);
			if (found) page.pdfPaths = [path, "Other.pdf"];
			v.adapter.externalWrite(s.store.path(id), paperBytes(page, [found ? incoming : win]));
			await s.pdfStore.ensureLoaded(id);
			expect(s.pdfStore.inkReady(id)).toBe(true);
		}
		const root = {} as HTMLElement;
		s.plugin.pdfIds.set(root, paperId);
		v.local.set(key, JSON.stringify([{ id: paperId, from: keptId, path, had: ["old"] }]));
		s.plugin.attachPdfPendingDeletes();
		s.plugin.pdfIds.delete(root);
		await s.plugin.pairedInkLeaves(paperId, path, keptId);
		await s.store.flush();
		expect(fileLinks(v, s, keptId), "only fresh membership moves").toEqual([win, group("in", "fresh")]);
		expect(ids(JSON.parse(v.adapter.files.get(s.store.path(keptId))!).strokes)).toEqual(["old", "clash", "fresh"]);
		expect(v.local.has(key)).toBe(false);
	}],
	["a failed read keeps the held link until a sound revision removes it", async () => {
		const link = group("old", "a");
		const { v, s, path, page } = await loadedPaper([link]);
		v.adapter.externalWrite(path, "{");
		expect(await s.pdfStore.reloadExternal(paperId)).toBe(false);
		expect(s.pdfStore.inkReady(paperId)).toBe(false);
		expect(s.links.links(paperId)).toEqual([link]);
		expect(ids(s.pdfStore.strokes(paperId))).toEqual(["a"]);
		v.adapter.externalWrite(path, serializePage(page));
		expect(await s.pdfStore.reloadExternal(paperId), "recovered file removes the old link").toBe(true);
		expect(s.links.links(paperId)).toEqual([]);
		s.pdfStore.save(paperId);
		await s.store.flush();
		expect(fileLinks(v, s, paperId)).toEqual([]);
	}],
	["closed retry delivers a refused link once and cannot resurrect a cleared link", async () => {
		const v = vault(), s = session(v);
		const stroke = line("a", 20, 30), link = group("once", "a");
		v.adapter.externalWrite(s.store.path(keptId), paperBytes(paper(keptId, [stroke]), [link]));
		v.adapter.externalWrite(s.store.path(paperId), serializePage(paper(paperId, [stroke])));
		await s.pdfStore.ensureLoaded(paperId);
		const carry = () => s.plugin.carryFromOldContent(paperId, "Paper.pdf", paperId, () => true);
		vi.spyOn(s.pdfStore, "carryLinksInto").mockReturnValueOnce(false);
		expect(await carry()).toBe("refused");
		expect(s.links.links(paperId)).toEqual([]);
		expect(await carry(), "the refusal was not delivered").toBe(true);
		expect(s.links.links(paperId)).toEqual([link]);
		expect(s.pdfStore.restoreRevision(paperId, paper(paperId, [stroke]))).toBe(true);
		s.pdfStore.save(paperId);
		await s.store.flush();
		expect(await carry()).toBe(false);
		expect(s.links.links(paperId), "no duplicate delivery").toEqual([]);
		expect(fileLinks(v, s, paperId)).toEqual([]);
	}],
	["interrupted save and competing write preserve both files and exact ink through reopen", async () => {
		const v = vault(), s = session(v);
		const stroke = line("a", 20, 30), link = group("one", "a");
		const original = paper(paperId, [stroke]);
		original.unknownTop.future = { value: 2 };
		original.unknownByObject.a = { extra: [true, 2] };
		const path = s.store.path(paperId), old = serializePage(original);
		v.adapter.externalWrite(path, old);
		await s.pdfStore.ensureLoaded(paperId);
		const generation = s.pdfStore.generation(paperId)!;
		expect(s.links.carryLinksInto(paperId, paper(keptId, [stroke], [link]))).toBe(true);
		expect(s.pdfStore.forgetIfUnchanged(paperId, generation)).toBe(false);
		v.adapter.failWriteTimes = 1;
		expect(await s.store.flushPage(paperId)).toBe(false);
		expect(v.adapter.files.get(path)).toBe(old);
		expect(s.store.hasQueuedWrite(paperId)).toBe(true);
		const peer = serializePage({ ...original, strokes: [stroke, line("peer", 120, 140)] });
		v.adapter.externalWrite(path, peer);
		const stamp = v.adapter.mtimes.get(path)!;
		expect(await s.store.flushPage(paperId)).toBe(true);
		expect(s.store.hasQueuedWrite(paperId)).toBe(false);
		expect(v.adapter.files.get(path.replace(/\.json$/, ".conflict-" + stamp + ".json"))).toBe(peer);
		const saved = v.adapter.files.get(path)!;
		const { pdfLinks, ...rest } = JSON.parse(saved);
		expect(pdfLinks).toEqual([link]);
		expect(JSON.stringify(rest), "original bytes except for the link key").toBe(old);
		const again = session(v);
		await again.pdfStore.ensureLoaded(paperId);
		expect(again.links.links(paperId)).toEqual([link]);
		expect(again.pdfStore.strokes(paperId)).toEqual(parsePage(old, paperId).data.strokes);
		expect(v.adapter.files.get(path)).toBe(saved);
	}],
	["opaque source rides intact and a link never uses another page's stroke", async () => {
		const { s, v, page } = await loadedPaper([{ ...group("wrong", "a"), page: 2 }]);
		expect(s.links.links(paperId)).toEqual([]);
		const future = { opaque: ["future", { nested: true }] };
		const other = parsePage(paperBytes(paper(keptId, page.strokes), future), keptId).data;
		const target = "pdf-abcdef0123456789";
		await s.pdfStore.ensureLoaded(target);
		expect(s.pdfStore.carryInto(target, page.strokes, other)).toBe(true);
		await s.store.flush();
		expect(JSON.parse(v.adapter.files.get(s.store.path(target))!).pdfLinks).toEqual(future);
		expect(s.links.carryLinksInto(target, paper(keptId, page.strokes, [group("no", "a")]))).toBe(false);
	}],
];
it.each(storageRows)("PDF storage: %s", async (_name, run) => { await run(); });

async function renamePaper() {
	const from = "Notes/A.md", to = "Notes/B.md";
	const link = { ...group("live", "a"), target: { path: from } };
	const { v, s, path, bytes } = await loadedPaper([link]);
	v.notes.add(from);
	expect(s.links.links(paperId)).toEqual([link]);
	expect(v.adapter.writeAttempts).toBe(0);

	const handlers = s.app.vault.renameHandlers();
	expect(handlers, "the vault rename listener").toHaveLength(1);
	const event = vi.fn(handlers[0]!);
	handlers[0] = event;
	const save = vi.spyOn(s.plugin, "saveData");
	const flush = vi.spyOn(s.plugin, "flushSettings");

	async function rename() {
		await s.renameNote(from, to);
		expect(event).toHaveBeenCalledTimes(1);
		expect(event).toHaveBeenCalledWith(expect.objectContaining({ path: to, extension: "md" }), from);
	}
	async function unchangedInk(current = s) {
		await current.store.flush();
		expect(v.adapter.writeAttempts, "no ink write, even of identical bytes").toBe(0);
		expect(v.adapter.files.get(path)).toBe(bytes);
		expect(current.links.links(paperId)).toEqual([link]);
	}
	return { v, s, pair: [from, to], event, save, flush, rename, unchangedInk };
}

const renameRows: Array<[string, () => Promise<void>]> = [
	["one Markdown rename appends exactly one pair", async () => {
		const { s, pair, rename, save, unchangedInk } = await renamePaper();
		await rename();
		expect(s.plugin.settings.linkRenames, "one pair in memory").toEqual([pair]);
		expect(save).not.toHaveBeenCalled();
		await unchangedInk();
	}],
	["one delayed save persists the pair for a fresh session", async () => {
		const { v, s, pair, rename, save, flush, unchangedInk } = await renamePaper();
		await rename();
		await vi.advanceTimersByTimeAsync(0);
		expect(flush).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
		expect(v.data.current).toBeNull();
		await vi.advanceTimersByTimeAsync(5000);
		await s.plugin.settingsWriting;
		expect(v.data.current?.linkRenames, "one pair in data.json").toEqual([pair]);
		expect(flush).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ linkRenames: [pair] }));
		await unchangedInk();
		const again = session(v);
		expect(again.plugin.settings.linkRenames, "pair after restart").toEqual([pair]);
		await again.pdfStore.ensureLoaded(paperId);
		await unchangedInk(again);
	}],
	["a text file rename neither appends nor saves", async () => {
		const { v, s, event, save, flush, unchangedInk } = await renamePaper();
		const before = s.plugin.settingsBaseline.linkRenames;
		const file = Object.assign(new TFile(), { path: "Notes/B.txt", extension: "txt", name: "B.txt", basename: "B" });
		for (const handler of s.app.vault.renameHandlers()) await handler(file, "Notes/A.txt");
		expect(event).toHaveBeenCalledTimes(1);
		expect(event).toHaveBeenCalledWith(file, "Notes/A.txt");
		await vi.advanceTimersByTimeAsync(5000);
		await s.plugin.settingsWriting;
		expect(s.plugin.settings.linkRenames).toEqual(before);
		expect(flush).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
		expect(v.data.current).toBeNull();
		await unchangedInk();
	}],
	["settings without rename history load an empty list without writing", async () => {
		const v = vault();
		const disk = { savedViews: [] };
		v.data.current = disk;
		const s = session(v);
		const save = vi.spyOn(s.plugin, "saveData");
		expect(s.plugin.settings.linkRenames, "missing history defaults to an empty list").toEqual([]);
		await vi.advanceTimersByTimeAsync(5000);
		await s.plugin.settingsWriting;
		expect(save).not.toHaveBeenCalled();
		expect(v.data.current).toBe(disk);
		expect(v.data.current).toEqual({ savedViews: [] });
	}],
	["valid path pairs survive a mixed settings list", async () => {
		const v = vault();
		const pairs = [["A.md", "B.md"], ["B.md", "C.md"]];
		const raw = [null, pairs[0], "ab", [], ["A.md"], [2, "B.md"], ["A.md", false],
			["", "B.md"], ["A.md", ""], ["A.md", "B.md", "C.md"], pairs[1]];
		v.data.current = { linkRenames: raw };
		const before = JSON.stringify(v.data.current);
		const { plugin } = session(v);
		expect(plugin.settings.linkRenames).toEqual(pairs);
		expect(plugin.settingsFrom({ linkRenames: "ab" }).linkRenames).toEqual([]);
		expect(JSON.stringify(v.data.current)).toBe(before);
	}],
	["newest 500 valid renames survive load and the next append", async () => {
		const v = vault();
		const pairs = Array.from({ length: 501 }, (_, i) => [`n${i}.md`, `n${i + 1}.md`]);
		v.data.current = { linkRenames: [...pairs, null] };
		const s = session(v);
		expect(s.plugin.settings.linkRenames).toHaveLength(500);
		expect(s.plugin.settings.linkRenames).toEqual(pairs.slice(1));
		await s.renameNote("n501.md", "n502.md");
		const expected = [...pairs.slice(2), ["n501.md", "n502.md"]];
		expect(s.plugin.settings.linkRenames).toEqual(expected);
		await vi.advanceTimersByTimeAsync(5000);
		await s.plugin.settingsWriting;
		expect(v.data.current.linkRenames).toEqual(expected);
		expect(session(v).plugin.settings.linkRenames).toEqual(expected);
	}],
	["two quick renames share one delayed save", async () => {
		const { v, s, pair, rename, event, save, flush, unchangedInk } = await renamePaper();
		await rename();
		await vi.advanceTimersByTimeAsync(1000);
		await s.renameNote("Notes/B.md", "Notes/C.md");
		expect(event).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1000);
		expect(flush).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1000);
		await s.plugin.settingsWriting;
		expect(flush).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalledTimes(1);
		expect(v.data.current?.linkRenames).toEqual([pair, ["Notes/B.md", "Notes/C.md"]]);
		await unchangedInk();
	}],
	["unreadable settings stay untouched after a Markdown rename", async () => {
		const { v, s, rename, save, flush, unchangedInk } = await renamePaper();
		s.plugin.settingsReadFailed = true;
		await rename();
		expect(s.plugin.settingsDirty).toBe(false);
		expect(s.plugin.settingsTimer).toBeNull();
		await vi.advanceTimersByTimeAsync(5000);
		expect(flush).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
		expect(v.data.current).toBeNull();
		await unchangedInk();
	}],
];
it.each(renameRows)("PDF B12: %s", async (_name, run) => { await run(); });

type RenamePair = [string, string];
const oldEdge: RenamePair = ["Old.md", "Kept.md"];
const firstEdge: RenamePair = ["Notes/A.md", "Notes/B.md"];
const secondEdge: RenamePair = ["Notes/C.md", "Notes/D.md"];
const fullHistory = (): RenamePair[] => Array.from({ length: 500 }, (_, i) => ["old" + i + ".md", "new" + i + ".md"]);

async function historyPaper(seed: RenamePair[] | null = [oldEdge]) {
	const link = { ...group("live", "a"), target: { path: firstEdge[0] } };
	const { v, s, path, bytes } = await loadedPaper([link]);
	v.data.current = seed === null ? null : { linkRenames: seed, savedViews: ["base"], otherSetting: { revision: 1 } };
	const disk = () => JSON.stringify(v.data.current);
	const writes: string[] = [];
	const readers = [s];
	function device() {
		const d = session({ ...v, notes: new Set([...v.notes, firstEdge[0], secondEdge[0]]), local: new Map() });
		readers.push(d);
		const p = d.plugin;
		Object.assign(d.app.workspace, { onLayoutReady: () => {}, iterateAllLeaves: () => {} });
		Object.assign(p, {
			manifest: { dir: ".obsidian/plugins/handwriting" },
			applyPaperTo: () => {}, applyBooxMode: () => {}, refreshSettingSurfaces: () => {},
		});
		const load = vi.spyOn(p, "loadData");
		const saveData = p.saveData.bind(p);
		function send(data: unknown): Promise<void> {
			const result = saveData(data);
			writes.push(disk());
			return result;
		}
		const save = vi.spyOn(p, "saveData").mockImplementation(send);
		const handlers = d.app.vault.renameHandlers();
		expect(handlers).toHaveLength(1);
		const event = vi.fn(handlers[0]!);
		handlers[0] = event;
		async function rename(pair: RenamePair) {
			const count = event.mock.calls.length;
			await d.renameNote(...pair);
			expect(event).toHaveBeenCalledTimes(count + 1);
			expect(event).toHaveBeenLastCalledWith(expect.objectContaining({ path: pair[1], extension: "md" }), pair[0]);
		}
		return { p, load, save, send, rename };
	}
	function syncViews() {
		v.data.current = { ...v.data.current, savedViews: ["remote"], otherSetting: { revision: 2 } };
		return disk();
	}
	async function reopen() {
		const before = disk();
		const again = session(v);
		for (const current of [...readers, again]) {
			await current.pdfStore.ensureLoaded(paperId);
			expect(current.pdfStore.inkReady(paperId)).toBe(true);
			await current.store.flush();
			expect(current.links.links(paperId)).toEqual([link]);
			expect(v.adapter.files.get(path)).toBe(bytes);
			expect(v.adapter.writeAttempts).toBe(0);
		}
		expect(disk()).toBe(before);
		if (writes.length) expect(writes.at(-1)).toBe(before);
		const settings = again.plugin.settings;
		expect(settings.linkRenames).toEqual(v.data.current?.linkRenames ?? []);
		if (v.data.current) {
			expect(settings.savedViews).toEqual(v.data.current.savedViews);
			expect(settings.otherSetting).toEqual(v.data.current.otherSetting);
		}
		return settings.linkRenames as RenamePair[];
	}
	expect(s.links.links(paperId)).toEqual([link]);
	expect(v.adapter.writeAttempts).toBe(0);
	vi.stubGlobal("document", { body: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } } });
	return { v, device, disk, writes, syncViews, reopen };
}

it.each([false, true])("H6: two rejected writes around a peer rename at 500, second reached disk %s", async reached => {
	const seed = fullHistory(), h = await historyPaper(seed), a = h.device(), b = h.device();
	const last: RenamePair = [firstEdge[1], "Notes/E.md"];
	const reject = async (written: boolean) => {
		const failure = new Error("save refused");
		a.save.mockImplementationOnce(async data => {
			if (written) await a.send(data);
			throw failure;
		});
		await expect(a.p.flushSettings()).rejects.toBe(failure);
	};
	await a.rename(firstEdge);
	await reject(true);
	await b.rename(secondEdge);
	await b.p.flushSettings();
	expect(h.v.data.current?.linkRenames).toEqual([...seed.slice(2), firstEdge, secondEdge]);
	await a.rename(last);
	await reject(reached);
	await a.p.flushSettings();
	expect(await h.reopen()).toEqual([...seed.slice(3), firstEdge, secondEdge, last]);
	expect(a.p.settingsDirty).toBe(false);
});

for (const reached of [false, true]) {
	it("H4: capped rename retry after rejection " + (reached ? "after disk" : "before disk"), async () => {
		const back: RenamePair = [firstEdge[1], firstEdge[0]];
		const seed = [firstEdge, back, ...fullHistory().slice(2, 498), firstEdge, back];
		const h = await historyPaper(seed), a = h.device();
		await a.rename(firstEdge);
		const fail = new Error("save refused");
		a.save.mockImplementationOnce(async data => {
			if (reached) await a.send(data);
			throw fail;
		});
		await expect(a.p.flushSettings()).rejects.toBe(fail);
		const expected = [...seed.slice(1), firstEdge];
		expect(h.v.data.current?.linkRenames).toEqual(reached ? expected : seed);
		expect(a.p.settingsDirty).toBe(true);
		await a.p.flushSettings();
		const saved = await h.reopen();
		expect(saved.at(-1), "last rename survives the retry").toEqual(firstEdge);
		expect(saved).toEqual(expected);
		expect(a.p.settingsDirty).toBe(false);
	});
}

const conflictRows: Array<[string, () => Promise<void>]> = [
	["a missing settings file permits the first save", async () => {
		const h = await historyPaper(null);
		const a = h.device();
		await a.rename(firstEdge);
		await vi.advanceTimersByTimeAsync(1999);
		expect([a.load.mock.calls.length, h.disk(), a.p.settingsDirty]).toEqual([0, "null", true]);
		await vi.advanceTimersByTimeAsync(1);
		await a.p.settingsWriting;
		expect(a.load).toHaveBeenCalledTimes(1);
		expect(await a.load.mock.results[0]!.value).toBeNull();
		expect([a.save.mock.calls.length, a.p.settingsDirty]).toEqual([1, false]);
		expect(await h.reopen()).toEqual([firstEdge]);
	}],
	["a clean reread keeps another device's unrelated settings", async () => {
		const h = await historyPaper();
		const a = h.device();
		await a.rename(firstEdge);
		const latest = h.syncViews();
		await vi.advanceTimersByTimeAsync(2000);
		await a.p.settingsWriting;
		expect(a.load).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(await a.load.mock.results[0]!.value)).toBe(latest);
		expect(a.save).toHaveBeenCalledTimes(1);
		expect(await h.reopen()).toEqual([oldEdge, firstEdge]);
		expect(h.v.data.current).toMatchObject({ savedViews: ["remote"], otherSetting: { revision: 2 } });
	}],
	["sequential writers at capacity drop exactly the two oldest pairs", async () => {
		const seed = fullHistory();
		const h = await historyPaper(seed);
		const a = h.device();
		await a.rename(firstEdge);
		await a.p.flushSettings();
		expect(h.v.data.current?.linkRenames).toEqual([...seed.slice(1), firstEdge]);
		const b = h.device();
		await b.rename(secondEdge);
		await b.p.flushSettings();
		expect(h.writes).toHaveLength(2);
		expect(await h.reopen()).toEqual([...seed.slice(2), firstEdge, secondEdge]);
	}],
	["hide with no local edit leaves the latest file alone", async () => {
		const h = await historyPaper();
		const a = h.device();
		const latest = h.syncViews();
		a.p.flushOnHide();
		await vi.advanceTimersByTimeAsync(2000);
		expect(await h.reopen()).toEqual([oldEdge]);
		expect([a.load.mock.calls.length, a.save.mock.calls.length, h.disk()]).toEqual([0, 0, latest]);
	}],
];

type SavePath = "ordinary" | "signal" | "hide" | "capacity" | "same source";

async function sharedRenames(path: SavePath, reverse = false) {
	const seed = path === "capacity" ? fullHistory() : [oldEdge];
	const h = await historyPaper(seed);
	const a = h.device(), b = h.device();
	const other: RenamePair = path === "same source" ? [firstEdge[0], "Notes/Other.md"] : secondEdge;
	expect(a.p.settingsBaseline.linkRenames).toEqual(seed);
	expect(b.p.settingsBaseline.linkRenames).toEqual(seed);
	expect(a.p.settings.linkRenames).not.toBe(b.p.settings.linkRenames);
	await a.rename(firstEdge);
	await b.rename(other);
	const early = reverse ? b : a, late = reverse ? a : b;
	const one = reverse ? other : firstEdge, two = reverse ? firstEdge : other;
	expect(early.p.settings.linkRenames).toEqual([...seed, one].slice(-500));
	expect(late.p.settings.linkRenames).toEqual([...seed, two].slice(-500));
	expect(h.writes).toHaveLength(0);
	await early.p.flushSettings();
	expect(h.writes).toHaveLength(1);
	const first = h.disk();
	expect(h.v.data.current?.linkRenames).toEqual([...seed, one].slice(-500));
	expect(late.p.settingsDirty).toBe(true);
	if (path === "signal") {
		await vi.advanceTimersByTimeAsync(1000);
		expect(late.load).not.toHaveBeenCalled();
		await late.p.onExternalSettingsChange();
	} else if (path === "hide") {
		late.p.flushOnHide();
		expect(late.load).not.toHaveBeenCalled();
	} else {
		await late.p.flushSettings();
	}
	await late.p.settingsWriting;
	await vi.advanceTimersByTimeAsync(3000);
	await late.p.settingsWriting;
	if (path !== "hide") {
		expect(late.load).toHaveBeenCalled();
		expect(JSON.stringify(await late.load.mock.results[0]!.value)).toBe(first);
	}
	const restart = await h.reopen();
	const images = h.writes.slice(1).map(raw => JSON.parse(raw).linkRenames as RenamePair[]);
	expect(h.v.data.current).toMatchObject({ savedViews: ["base"], otherSetting: { revision: 1 } });
	if (path === "same source") {
		expect(restart[0]).toEqual(oldEdge);
		console.info("same source", JSON.stringify({ one, two, images, restart, pending: late.p.settingsDirty }));
		return;
	}
	const prefix = seed.slice(Math.max(0, seed.length + 2 - 500));
	function retained(rows: RenamePair[]) {
		return rows.length === prefix.length + 2 && JSON.stringify(rows.slice(0, -2)) === JSON.stringify(prefix)
			&& JSON.stringify(rows.slice(-2).sort()) === JSON.stringify([one, two].sort());
	}
	console.info("shared history", JSON.stringify({ path, reverse, writes: images.length,
		last: restart.slice(-2), length: restart.length, pending: late.p.settingsDirty }));
	const deferred = !images.length && h.disk() === first && late.p.settingsDirty
		&& JSON.stringify(late.p.settings.linkRenames) === JSON.stringify([...seed, two].slice(-500));
	expect({
		everyWrite: images.every(retained), keptOrPending: retained(restart) || deferred,
	}).toEqual({ everyWrite: true, keptOrPending: true });
}

conflictRows.push(
	["disjoint renames survive the first device saving first", () => sharedRenames("ordinary")],
	["disjoint renames survive the second device saving first", () => sharedRenames("ordinary", true)],
	["an external change during debounce preserves both renames", () => sharedRenames("signal")],
	["hide preserves both devices' renames", () => sharedRenames("hide")],
	["hide preserves both renames in reverse save order", () => sharedRenames("hide", true)],
	["disjoint renames at capacity replace only the oldest two pairs", () => sharedRenames("capacity")],
	["observe competing destinations in save order", () => sharedRenames("same source")],
	["observe competing destinations in reverse save order", () => sharedRenames("same source", true)],
);

async function saveInterruption(failure: "missing" | "undefined" | "reject" | "write") {
	const h = await historyPaper();
	const a = h.device();
	await a.rename(firstEdge);
	const latest = h.syncViews();
	const baseline = JSON.stringify(a.p.settingsBaseline);
	if (failure === "missing") h.v.data.current = null;
	const protectedBytes = h.disk();
	const error = new Error("settings unavailable");
	if (failure === "undefined" || failure === "missing") {
		if (failure === "undefined") a.load.mockResolvedValueOnce(undefined);
		await vi.advanceTimersByTimeAsync(2000);
		await a.p.settingsWriting;
		expect(await a.load.mock.results[0]!.value).toBe(failure === "missing" ? null : undefined);
	} else {
		if (failure === "reject") a.load.mockRejectedValueOnce(error);
		else a.save.mockRejectedValueOnce(error);
		await expect(a.p.flushSettings()).rejects.toBe(error);
		if (failure === "write") expect(JSON.stringify(await a.load.mock.results[0]!.value)).toBe(latest);
	}
	expect(a.load).toHaveBeenCalledTimes(1);
	expect(a.p.settings.linkRenames).toEqual([oldEdge, firstEdge]);
	const beforeRecovery = {
		unchanged: h.disk() === protectedBytes, baseline: JSON.stringify(a.p.settingsBaseline) === baseline, pending: a.p.settingsDirty,
		attempts: a.save.mock.calls.length, committed: h.writes.length,
	};
	if (failure === "missing" && h.v.data.current === null) h.v.data.current = JSON.parse(latest);
	await a.p.flushSettings();
	await vi.advanceTimersByTimeAsync(3000);
	const restart = await h.reopen();
	const view = h.v.data.current;
	const recovery = {
		cleanRead: a.load.mock.calls.length === 2 && JSON.stringify(await a.load.mock.results[1]!.value) === latest,
		committed: h.writes.length, pending: a.p.settingsDirty, restart,
		views: view?.savedViews, other: view?.otherSetting,
	};
	expect({ beforeRecovery, recovery }).toEqual({
		beforeRecovery: { unchanged: true, baseline: true, pending: true, attempts: failure === "write" ? 1 : 0, committed: 0 },
		recovery: { cleanRead: true, committed: 1, pending: false, restart: [oldEdge, firstEdge],
			views: ["remote"], other: { revision: 2 } },
	});
}

conflictRows.push(
	["a file missing after a known baseline cannot be recreated from stale settings", () => saveInterruption("missing")],
	["an undefined save-time reread defers the write until a clean read", () => saveInterruption("undefined")],
	["a rejected reread leaves work pending for a clean flush", () => saveInterruption("reject")],
	["a failed write leaves work pending for a clean flush", () => saveInterruption("write")],
	["hide during a read cannot overwrite a newer unrelated setting", async () => {
		const h = await historyPaper();
		const a = h.device();
		await a.rename(firstEdge);
		const old = JSON.parse(h.disk());
		let release!: (value: unknown) => void;
		a.load.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
		const saving = a.p.flushSettings();
		expect(a.p.settingsReading).toBe(true);
		const latest = h.syncViews();
		a.p.flushOnHide();
		const atHide = h.disk();
		const calls = a.load.mock.calls.length;
		release(old);
		await saving;
		await vi.advanceTimersByTimeAsync(3000);
		const restart = await h.reopen();
		expect(calls).toBe(1);
		expect(a.load).toHaveBeenCalledTimes(2);
		const intact = (raw: string) => {
			const { savedViews, otherSetting } = JSON.parse(raw);
			return JSON.stringify([savedViews, otherSetting]) === JSON.stringify([["remote"], { revision: 2 }]);
		};
		expect({
			atHide: atHide === latest || intact(atHide), allWrites: h.writes.every(intact),
			reread: intact(JSON.stringify(await a.load.mock.results[1]!.value)), restart, pending: a.p.settingsDirty,
		}).toEqual({ atHide: true, allWrites: true, reread: true, restart: [oldEdge, firstEdge], pending: false });
	}],
);

async function startupInterruption(duringFailure: boolean) {
	const h = await historyPaper(null);
	const a = h.device();
	h.v.data.current = { linkRenames: [oldEdge] };
	const latest = h.syncViews();
	const read = h.v.adapter.read.bind(h.v.adapter);
	const file = a.p.manifest.dir + "/data.json";
	vi.spyOn(h.v.adapter, "read").mockImplementation(path => path === file ? Promise.resolve(h.disk()) : read(path));
	for (let i = 0; i < 4; i++) a.load.mockResolvedValueOnce(undefined);
	const loading = a.p.loadSettings();
	await vi.advanceTimersByTimeAsync(1000);
	await loading;
	expect(a.load).toHaveBeenCalledTimes(4);
	expect(h.v.adapter.read).toHaveBeenCalledWith(file);
	expect(a.p.settingsReadFailed).toBe(true);
	if (duringFailure) await a.rename(firstEdge);
	await vi.advanceTimersByTimeAsync(3000);
	expect(a.save).not.toHaveBeenCalled();
	expect(h.disk()).toBe(latest);
	const inMemory = a.p.settings.linkRenames.slice();
	await a.p.onExternalSettingsChange();
	await a.p.settingsWriting;
	expect(a.p.settingsReadFailed).toBe(false);
	expect(JSON.stringify(await a.load.mock.results[4]!.value)).toBe(latest);
	if (!duringFailure) await a.rename(firstEdge);
	await vi.advanceTimersByTimeAsync(3000);
	await a.p.flushSettings();
	const restart = await h.reopen();
	expect(h.v.data.current).toMatchObject({ savedViews: ["remote"], otherSetting: { revision: 2 } });
	console.info("startup recovery", JSON.stringify({ duringFailure, inMemory, restart, saves: h.writes.length }));
	expect({ restart, saves: h.writes.length, pending: a.p.settingsDirty })
		.toEqual({ restart: [oldEdge, firstEdge], saves: 1, pending: false });
}

conflictRows.push(
	["a rename after clean startup recovery persists", () => startupInterruption(false)],
	["a rename during failed startup survives a later clean read", () => startupInterruption(true)],
);

conflictRows.push(
	["F5: an unchanged full rename history with a repeated edge accepts the next rename", async () => {
		const seed = fullHistory();
		seed[499] = seed[0]!;
		const h = await historyPaper(seed);
		const a = h.device();
		await a.rename(firstEdge);
		await a.p.flushSettings();
		expect(await h.reopen()).toEqual([...seed.slice(1), firstEdge]);
		expect(h.writes).toHaveLength(1);
	}],
	["a repeated rename keeps its multiplicity across the cap", async () => {
		const seed = fullHistory().slice(0, 497);
		const back: RenamePair = [firstEdge[1], firstEdge[0]];
		const raw = [...seed, oldEdge, secondEdge, firstEdge, back];
		const h = await historyPaper(raw);
		const a = h.device();
		expect(a.p.settings.linkRenames).toEqual(raw.slice(1));
		await a.rename(firstEdge);
		await a.p.flushSettings();
		expect(h.writes).toHaveLength(1);
		expect(await h.reopen()).toEqual([...raw.slice(2), firstEdge]);
	}],
	["hide during an unacknowledged write keeps the next rename owed", async () => {
		const seed = fullHistory().slice(1);
		const h = await historyPaper(seed);
		const a = h.device();
		const { send } = a;
		expect(a.save.getMockImplementation()).toBe(send);
		let ack!: () => void;
		const wait = new Promise<void>(resolve => { ack = resolve; });
		a.save.mockImplementationOnce(async (data: unknown) => { await send(data); await wait; });
		await a.rename(firstEdge);
		const saving = a.p.flushSettings();
		await vi.advanceTimersByTimeAsync(0);
		expect(h.v.data.current?.linkRenames).toEqual([...seed, firstEdge]);
		expect(a.p.settingsWriting).not.toBeNull();
		await a.rename(secondEdge);
		const latest = h.syncViews();
		a.p.flushOnHide();
		const queued = { writes: h.writes.length, unchanged: h.disk() === latest, owed: a.p.settingsWriteAgain };
		ack();
		await saving;
		await vi.advanceTimersByTimeAsync(3000);
		const restart = await h.reopen();
		expect(queued).toEqual({ writes: 1, unchanged: true, owed: true });
		expect(h.writes).toHaveLength(2);
		expect(h.v.data.current).toMatchObject({ savedViews: ["remote"], otherSetting: { revision: 2 } });
		expect(restart).toEqual([...seed.slice(1), firstEdge, secondEdge]);
	}],
);
it.each(conflictRows)("PDF rename conflict: %s", async (_name, run) => { await run(); });

for (const reverse of [false, true]) {
	for (const other of [false, true]) {
		const order = reverse ? "second device first" : "first device first";
		it("PDF rename hide: " + order + (other ? " with another setting" : " with only a rename"), async () => {
			const h = await historyPaper();
			const a = h.device(), b = h.device();
			await a.rename(firstEdge);
			await b.rename(secondEdge);
			const early = reverse ? b : a, late = reverse ? a : b;
			const edges = reverse ? [secondEdge, firstEdge] : [firstEdge, secondEdge];
			await early.p.flushSettings();
			if (other) late.p.settings.penReticle = false;
			late.p.flushOnHide();
			expect(late.save).toHaveBeenCalledTimes(other ? 1 : 0);
			if (other) expect(JSON.parse(h.writes[1]!)).toMatchObject({ linkRenames: [oldEdge], penReticle: false });
			await vi.advanceTimersByTimeAsync(0);
			await late.p.settingsWriting;
			expect(late.load).toHaveBeenCalled();
			expect(late.save).toHaveBeenCalledTimes(other ? 2 : 1);
			expect(late.p.settingsDirty).toBe(false);
			expect(await h.reopen()).toEqual([oldEdge, ...edges]);
			if (other) expect(h.v.data.current?.penReticle).toBe(false);
		});
	}
}

it("PDF rename hide: the snapshot read fails, the write lands and the fresh-read save starts at once", async () => {
	const h = await historyPaper();
	const a = h.device();
	await a.rename(firstEdge);
	a.p.settings.penReticle = false;
	a.load.mockRejectedValueOnce(new SyntaxError("Unexpected end of JSON input"));
	a.p.flushOnHide();
	expect(a.save).toHaveBeenCalledTimes(1);
	expect(JSON.parse(h.writes[0]!)).toMatchObject({ linkRenames: [oldEdge], penReticle: false });
	await vi.advanceTimersByTimeAsync(0);
	await a.p.settingsWriting;
	expect(a.load, "the snapshot read, then the fresh read").toHaveBeenCalledTimes(2);
	expect(a.save, "the hide's write, then the fresh-read save").toHaveBeenCalledTimes(2);
	expect(a.p.settingsDirty, "the hide's write landed: nothing is owed").toBe(false);
	expect(await h.reopen()).toEqual([oldEdge, firstEdge]);
	expect(h.v.data.current?.penReticle).toBe(false);
});

it("PDF rename refresh: preserve three successive events once beside another device's rename", async () => {
	const h = await historyPaper();
	const a = h.device(), b = h.device();
	const back: RenamePair = [firstEdge[1], firstEdge[0]];
	await a.rename(firstEdge);
	await a.rename(back);
	await a.rename(firstEdge);
	await b.rename(secondEdge);
	await b.p.flushSettings();
	await a.p.onExternalSettingsChange();
	await a.p.settingsWriting;
	await vi.advanceTimersByTimeAsync(2000);
	const expected = [oldEdge, secondEdge, firstEdge, back, firstEdge];
	expect(h.writes.slice(1).map(raw => JSON.parse(raw).linkRenames)).toEqual([expected]);
	expect(await h.reopen()).toEqual(expected);
});

for (const conflict of ["competing destinations", "missing overlap"]) {
	it("PDF rename save: " + conflict + " keeps the disk history and saves another setting", async () => {
		const h = await historyPaper();
		const a = h.device();
		await a.rename(firstEdge);
		const rival: RenamePair = [firstEdge[0], "Notes/Other.md"];
		const disk = conflict === "competing destinations" ? [oldEdge, rival] : [secondEdge];
		h.v.data.current = { ...h.v.data.current, linkRenames: disk };
		a.p.settings.penReticle = false;
		await a.p.flushSettings();
		expect(h.writes).toHaveLength(1);
		expect(JSON.parse(h.writes[0]!)).toMatchObject({ linkRenames: disk, penReticle: false });
		await a.p.onExternalSettingsChange();
		await a.p.settingsWriting;
		await a.p.flushSettings();
		expect(a.p.settings.linkRenames).toEqual([oldEdge, firstEdge]);
		expect(a.p.settingsDirty).toBe(true);
		expect(h.writes).toHaveLength(1);
		expect(await h.reopen()).toEqual(disk);
	});
}

for (const path of ["save", "refresh", "hide"]) {
	it("PDF settings bytes without a rename: " + path, async () => {
		const h = await historyPaper();
		const a = h.device();
		const expected = { ...a.p.settingsBaseline, penReticle: false };
		if (path !== "hide") {
			h.syncViews();
			expected.savedViews = ["remote"];
			expected.otherSetting = { revision: 2 };
		}
		a.p.settings.penReticle = false;
		a.p.settingsDirty = true;
		if (path === "refresh") await a.p.onExternalSettingsChange();
		else if (path === "hide") a.p.flushOnHide();
		else await a.p.flushSettings();
		await a.p.settingsWriting;
		expect(h.writes).toEqual([JSON.stringify(expected)]);
		expect(await h.reopen()).toEqual([oldEdge]);
	});
}

async function failedStartup(probe?: string) {
	const h = await historyPaper(null);
	const a = h.device();
	h.v.data.current = { linkRenames: [oldEdge], savedViews: ["base"], otherSetting: { revision: 1 } };
	const original = h.disk();
	const file = a.p.manifest.dir + "/data.json";
	const read = h.v.adapter.read.bind(h.v.adapter);
	vi.spyOn(h.v.adapter, "read").mockImplementation(path => path === file ? Promise.resolve(probe ?? h.disk()) : read(path));
	for (let i = 0; i < 4; i++) a.load.mockResolvedValueOnce(undefined);
	const loading = a.p.loadSettings();
	await vi.advanceTimersByTimeAsync(1000);
	await loading;
	expect(a.load).toHaveBeenCalledTimes(4);
	expect(h.v.adapter.read).toHaveBeenCalledWith(file);
	async function idle() {
		expect(a.p.settingsReadFailed).toBe(true);
		expect(a.p.settingsTimer).toBeNull();
		expect(a.p.settingsDirty).toBe(false);
		expect(a.p.settings.linkRenames).toEqual([]);
		await vi.advanceTimersByTimeAsync(2500);
		expect(a.save).not.toHaveBeenCalled();
		expect(h.disk()).toBe(original);
	}
	await idle();
	return { h, a, idle };
}

const startupRows: Array<[string, () => Promise<void>]> = [
	["ordered occurrences keep a repeated rename and a reversal", async () => {
		const { h, a, idle } = await failedStartup();
		const back: RenamePair = [firstEdge[1], firstEdge[0]];
		const events = [firstEdge, back, firstEdge, secondEdge];
		for (const pair of events) {
			await a.rename(pair);
			await idle();
		}
		const latest = h.syncViews();
		await a.p.onExternalSettingsChange();
		await vi.advanceTimersByTimeAsync(1999);
		expect(h.disk()).toBe(latest);
		expect(a.save).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await a.p.settingsWriting;
		const restart = await h.reopen();
		expect(h.v.data.current).toMatchObject({ savedViews: ["remote"], otherSetting: { revision: 2 } });
		expect({ restart, writes: h.writes.length }).toEqual({ restart: [oldEdge, ...events], writes: 1 });
	}],
	["further unreadable refreshes retain both pending renames", async () => {
		const { h, a, idle } = await failedStartup();
		for (const pair of [firstEdge, secondEdge]) {
			await a.rename(pair);
			a.load.mockResolvedValueOnce(undefined);
			await a.p.onExternalSettingsChange();
			await idle();
		}
		expect(a.load).toHaveBeenCalledTimes(6);
		h.syncViews();
		await a.p.onExternalSettingsChange();
		expect(a.p.settingsReadFailed).toBe(false);
		await vi.advanceTimersByTimeAsync(2000);
		await a.p.settingsWriting;
		const restart = await h.reopen();
		expect(h.v.data.current).toMatchObject({ savedViews: ["remote"], otherSetting: { revision: 2 } });
		expect({ restart, writes: h.writes.length }).toEqual({ restart: [oldEdge, firstEdge, secondEdge], writes: 1 });
	}],
	["a second clean refresh never doubles the startup batch", async () => {
		const { h, a, idle } = await failedStartup();
		await a.rename(firstEdge);
		await idle();
		await a.p.onExternalSettingsChange();
		await vi.advanceTimersByTimeAsync(500);
		await a.p.onExternalSettingsChange();
		const latest = h.syncViews();
		await vi.advanceTimersByTimeAsync(1499);
		expect(h.disk()).toBe(latest);
		expect(a.save).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1001);
		await a.p.settingsWriting;
		const saved = h.disk();
		await a.p.onExternalSettingsChange();
		await vi.advanceTimersByTimeAsync(3000);
		expect(h.disk()).toBe(saved);
		const restart = await h.reopen();
		expect(h.v.data.current).toMatchObject({ savedViews: ["remote"], otherSetting: { revision: 2 } });
		expect({ restart, writes: h.writes.length }).toEqual({ restart: [oldEdge, firstEdge], writes: 1 });
	}],
	["an unreadable final reread defers the batch until a later clean refresh", async () => {
		const { h, a, idle } = await failedStartup();
		await a.rename(firstEdge);
		await idle();
		await a.p.onExternalSettingsChange();
		const latest = h.syncViews();
		a.load.mockResolvedValueOnce(undefined);
		await vi.advanceTimersByTimeAsync(2000);
		await a.p.settingsWriting;
		expect(h.disk()).toBe(latest);
		expect(a.save).not.toHaveBeenCalled();
		const attempts = a.load.mock.calls.length;
		await a.p.onExternalSettingsChange();
		await vi.advanceTimersByTimeAsync(2500);
		await a.p.settingsWriting;
		const restart = await h.reopen();
		expect(h.v.data.current).toMatchObject({ savedViews: ["remote"], otherSetting: { revision: 2 } });
		expect({ attempts, restart, writes: h.writes.length }).toEqual({ attempts: 6, restart: [oldEdge, firstEdge], writes: 1 });
	}],
];

for (const point of ["unknown prefix", "conflicting refresh", "conflicting reread"] as const) {
	startupRows.push([point + " leaves the file untouched", async () => {
		const { h, a, idle } = await failedStartup(point === "unknown prefix" ? "{" : undefined);
		await a.rename(firstEdge);
		await idle();
		const remote: RenamePair = [firstEdge[0], "Notes/Elsewhere.md"];
		const history = point === "unknown prefix" ? [oldEdge] : [oldEdge, remote];
		if (point === "conflicting reread") await a.p.onExternalSettingsChange();
		h.v.data.current = { linkRenames: history };
		const latest = h.syncViews();
		if (point !== "conflicting reread") await a.p.onExternalSettingsChange();
		await vi.advanceTimersByTimeAsync(3000);
		await a.p.settingsWriting;
		expect(a.save).not.toHaveBeenCalled();
		expect(h.disk()).toBe(latest);
		expect(await h.reopen()).toEqual(history);
	}]);
}
it.each(startupRows)("PDF startup rename: %s", async (_name, run) => { await run(); });

const rereadRows: Array<[string, () => Promise<void>]> = [];

for (const queued of [false, true]) {
	rereadRows.push([queued ? "mixed edits stay owed across refusal and hide" : "an immediate save stays owed without a timer", async () => {
		const h = await historyPaper();
		const a = h.device();
		const owners = vi.fn(() => ({ local: "Mine.md" }));
		if (queued) {
			await a.rename(firstEdge);
			a.p.pageIds = { snapshot: owners };
			a.p.persistOwners();
			owners.mockReturnValue({ local: "Later.md" });
		}
		const baseline = JSON.stringify(a.p.settingsBaseline);
		const before = h.syncViews();
		a.p.settings.toolbarCorner = "top-left";
		a.load.mockResolvedValueOnce(undefined);
		const saving = a.p.persistSettings();
		if (queued) {
			a.p.settings.localEdit = "second";
			await Promise.all([saving, a.p.persistSettings()]);
		} else await saving;
		a.p.flushOnHide();
		await vi.advanceTimersByTimeAsync(3000);
		expect([a.load.mock.calls.length, a.save.mock.calls.length, h.writes.length, h.disk() === before]).toEqual([1, 0, 0, true]);
		expect(JSON.stringify(a.p.settingsBaseline)).toBe(baseline);
		expect([a.p.settingsReading, a.p.settingsWriting, a.p.settingsWriteAgain, a.p.settingsDirty, a.p.settingsTimer])
			.toEqual([false, null, false, true, null]);
		const latest = { savedViews: ["peer"], otherSetting: { revision: 3 }, pageOwners: { peer: "Peer.md" } };
		h.v.data.current = { ...h.v.data.current, ...latest };
		const clean = h.disk();
		let acknowledge!: () => void;
		const wait = new Promise<void>(resolve => { acknowledge = resolve; });
		a.save.mockImplementationOnce(async (data: unknown) => { await a.send(data); await wait; });
		const retry = a.p.flushSettings();
		await vi.advanceTimersByTimeAsync(0);
		expect(h.writes).toHaveLength(1);
		expect(JSON.stringify(a.p.settingsBaseline)).toBe(baseline);
		acknowledge();
		await retry;
		await vi.advanceTimersByTimeAsync(3000);
		expect(a.load).toHaveBeenCalledTimes(2);
		expect(JSON.stringify(await a.load.mock.results[1]!.value)).toBe(clean);
		const history = queued ? [oldEdge, firstEdge] : [oldEdge];
		const expected = { ...latest, toolbarCorner: "top-left", linkRenames: history,
			...(queued ? { localEdit: "second", pageOwners: { ...latest.pageOwners, local: "Mine.md" } } : {}) };
		expect(h.writes).toHaveLength(1);
		expect(a.save).toHaveBeenCalledTimes(1);
		expect(JSON.parse(h.writes[0]!)).toMatchObject(expected);
		expect(a.p.settingsBaseline).toMatchObject(expected);
		expect(a.p.settingsDirty).toBe(false);
		expect(owners).toHaveBeenCalledTimes(queued ? 1 : 0);
		expect(await h.reopen()).toEqual(history);
	}]);
}

for (const first of ["flush", "hide", "external load"]) {
	rereadRows.push(["disappearance after " + first + " cannot spend first creation again", async () => {
		const h = await historyPaper(null);
		const a = h.device();
		expect(a.p.freshInstall).toBe(true);
		if (first === "external load") {
			h.v.data.current = { linkRenames: [firstEdge], savedViews: ["external"] };
			await a.p.onExternalSettingsChange();
			expect(h.writes).toHaveLength(0);
		} else {
			await a.rename(firstEdge);
			if (first === "hide") {
				a.p.flushOnHide();
				expect(a.save).toHaveBeenCalledTimes(1);
				expect(a.load).not.toHaveBeenCalled();
				await a.p.settingsWriting;
			} else await a.p.flushSettings();
			expect(h.writes).toHaveLength(1);
			expect(JSON.parse(h.writes[0]!)).toMatchObject({ linkRenames: [firstEdge] });
		}
		const baseline = JSON.stringify(a.p.settingsBaseline);
		const previous = h.writes.length;
		const original = h.disk();
		h.v.data.current = null;
		await a.rename(secondEdge);
		await a.p.flushSettings();
		a.p.flushOnHide();
		await vi.advanceTimersByTimeAsync(3000);
		expect([h.disk() === "null", h.writes.length, a.save.mock.calls.length, a.p.settingsDirty]).toEqual([true, previous, previous, true]);
		expect(JSON.stringify(a.p.settingsBaseline)).toBe(baseline);
		const peer = { savedViews: ["returned"], otherSetting: { revision: 4 } };
		h.v.data.current = { ...JSON.parse(original), ...peer };
		await a.p.flushSettings();
		expect(h.writes).toHaveLength(previous + 1);
		expect(JSON.parse(h.writes[previous]!)).toMatchObject({ ...peer, linkRenames: [firstEdge, secondEdge] });
		expect(a.p.settingsDirty).toBe(false);
		expect(await h.reopen()).toEqual([firstEdge, secondEdge]);
	}]);
}

rereadRows.push(["startup whitespace must still be blank at save", async () => {
	const h = await historyPaper(null);
	const a = h.device();
	const file = a.p.manifest.dir + "/data.json";
	const read = h.v.adapter.read.bind(h.v.adapter);
	let text = " \n";
	const probe = vi.fn(() => Promise.resolve(text));
	vi.spyOn(h.v.adapter, "read").mockImplementation(path => path === file ? probe() : read(path));
	for (let i = 0; i < 4; i++) a.load.mockResolvedValueOnce(undefined);
	const loading = a.p.loadSettings();
	await vi.advanceTimersByTimeAsync(1000);
	await loading;
	expect([a.p.settingsReadFailed, a.p.freshInstall, probe.mock.calls.length]).toEqual([false, false, 1]);
	await a.rename(firstEdge);
	const peer = { savedViews: ["new"], otherSetting: { revision: 5 } };
	h.v.data.current = peer;
	text = h.disk();
	a.load.mockResolvedValueOnce(undefined);
	await a.p.flushSettings();
	expect([probe.mock.calls.length, a.save.mock.calls.length, h.disk() === text, a.p.settingsDirty]).toEqual([2, 0, true, true]);
	await a.p.flushSettings();
	expect(h.writes).toHaveLength(1);
	expect(JSON.parse(h.writes[0]!)).toMatchObject({ ...peer, linkRenames: [firstEdge] });
	expect(await h.reopen()).toEqual([firstEdge]);
}]);
it.each(rereadRows)("PDF settings reread: %s", async (_name, run) => { await run(); });

const retryHideRows: Array<[string, () => Promise<void>]> = [];
for (const refusal of ["missing", "unreadable"]) {
	for (const point of ["read", "acknowledgment"]) {
		retryHideRows.push([refusal + " then hide during retry " + point, async () => {
			const h = await historyPaper();
			const a = h.device();
			await a.rename(firstEdge);
			const owners = vi.fn(() => ({ local: "Mine.md" }));
			a.p.pageIds = { snapshot: owners };
			a.p.persistOwners();
			owners.mockReturnValue({ local: "Later.md" });
			const baseline = JSON.stringify(a.p.settingsBaseline);
			if (refusal === "missing") h.v.data.current = null;
			else a.load.mockResolvedValueOnce(undefined);
			const original = h.disk();
			await a.p.flushSettings();
			expect(await a.load.mock.results[0]!.value).toBe(refusal === "missing" ? null : undefined);
			expect([a.p.settingsDirty, a.save.mock.calls.length, h.disk() === original]).toEqual([true, 0, true]);

			const peer = { savedViews: ["peer"], otherSetting: { revision: 6 }, pageOwners: { peer: "Peer.md" } };
			h.v.data.current = { ...peer, linkRenames: [oldEdge] };
			const fresh = h.disk();
			let release!: (value: unknown) => void;
			a.load.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
			let acknowledge!: () => void;
			const wait = new Promise<void>(resolve => { acknowledge = resolve; });
			a.save.mockImplementationOnce(async (data: unknown) => { await a.send(data); await wait; });
			const retry = a.p.flushSettings();
			expect(a.p.settingsReading).toBe(true);
			if (point === "read") a.p.flushOnHide();
			expect(a.save).not.toHaveBeenCalled();
			expect(h.disk()).toBe(fresh);
			release(JSON.parse(fresh));
			await vi.advanceTimersByTimeAsync(0);
			expect(a.p.settingsReading).toBe(false);
			expect(a.p.settingsWriting).not.toBeNull();
			expect(h.writes).toHaveLength(1);
			if (point === "acknowledgment") a.p.flushOnHide();
			expect(JSON.stringify(a.p.settingsBaseline)).toBe(baseline);
			acknowledge();
			await retry;
			const idle = () => [a.p.settingsDirty, a.p.settingsWriting, a.p.settingsReading,
				a.p.settingsWriteAgain, a.p.settingsTimer, a.load.mock.calls.length, a.save.mock.calls.length, h.writes.length];
			const settled = idle();

			const quitFlush = vi.spyOn(a.p, "flushSettings");
			const parked = vi.spyOn(a.p.pdfStore, "parkedInk").mockReturnValue(true);
			const tasks: Promise<void>[] = [];
			a.p.flushOnQuit({ add: (run: () => Promise<void>) => { tasks.push(run()); } });
			parked.mockRestore();
			expect(tasks).toHaveLength(1);
			await Promise.all(tasks);
			await vi.advanceTimersByTimeAsync(3000);
			expect(quitFlush).toHaveBeenCalledTimes(1);
			expect(quitFlush).toHaveBeenCalledWith();
			const expected = { ...peer, linkRenames: [oldEdge, firstEdge], pageOwners: { peer: "Peer.md", local: "Mine.md" } };
			for (const raw of h.writes) expect(JSON.parse(raw)).toMatchObject(expected);
			expect(a.p.settingsBaseline).toMatchObject(expected);
			expect(owners).toHaveBeenCalledTimes(1);
			expect(await h.reopen()).toEqual([oldEdge, firstEdge]);
			const clean = [false, null, false, false, null, 2, 1, 1];
			expect({ settled, afterQuit: idle() }).toEqual({ settled: clean, afterQuit: clean });
		}]);
	}
}
it.each(retryHideRows)("PDF retry hide: %s", async (_name, run) => { await run(); });

const startupRetryRows: Array<[string, () => Promise<void>]> = [];
const retryPeer = { savedViews: ["remote"], otherSetting: { revision: 2 } };
async function recoverRename() {
	const { h, a, idle } = await failedStartup();
	await a.rename(firstEdge);
	await idle();
	h.syncViews();
	await a.p.onExternalSettingsChange();
	expect(a.p.settingsReadFailed).toBe(false);
	expect(a.p.settingsBaseline).toMatchObject({ ...retryPeer, linkRenames: [oldEdge] });
	expect(a.p.settingsDirty).toBe(false);
	return { h, a };
}

for (const path of ["clean flush", "quit task", "unload flush", "hide and resume", "unrelated persist", "busy writer"]) {
	startupRetryRows.push([path + " at 1999ms", async () => {
		const { h, a } = await recoverRename();
		await a.rename(secondEdge);
		await vi.advanceTimersByTimeAsync(1999);
		expect(a.save).not.toHaveBeenCalled();
		expect(a.p.settingsDirty).toBe(false);
		const extra = path === "busy writer" || path === "unrelated persist";
		const expected = [oldEdge, firstEdge, secondEdge];
		if (extra) {
			a.p.settings.retryLocal = 7;
			let release!: () => void;
			const wait = new Promise<void>(resolve => { release = resolve; });
			if (path === "busy writer") a.save.mockImplementationOnce(async (data: unknown) => { await a.send(data); await wait; });
			const other = a.p.persistSettings();
			await vi.advanceTimersByTimeAsync(path === "busy writer" ? 100 : 0);
			expect(h.writes).toHaveLength(1);
			expect(JSON.parse(h.writes[0]!)).toMatchObject({ ...retryPeer, retryLocal: 7, linkRenames: [oldEdge] });
			release();
			await other;
		} else if (path === "hide and resume") {
			a.p.flushOnHide();
			expect(a.save).not.toHaveBeenCalled();
			expect(a.p.settings.linkRenames).toEqual([oldEdge]);
		} else if (path === "quit task") {
			const parked = vi.spyOn(a.p.pdfStore, "parkedInk").mockReturnValue(true);
			const tasks: Promise<void>[] = [];
			a.p.flushOnQuit({ add: (run: () => Promise<void>) => { tasks.push(run()); } });
			parked.mockRestore();
			expect(tasks).toHaveLength(1);
			await Promise.all(tasks);
		} else if (path === "unload flush") {
			a.p.unloaded = true;
			await a.p.finishPersistence();
		} else await a.p.flushSettings();
		const atReturn = h.writes.length;
		await vi.advanceTimersByTimeAsync(4000);
		await a.p.settingsWriting;
		for (const raw of h.writes) expect(JSON.parse(raw)).toMatchObject({ ...retryPeer, ...(extra ? { retryLocal: 7 } : {}) });
		const restart = await h.reopen();
		const payloads = h.writes.map(raw => JSON.parse(raw).linkRenames);
		const baseline = a.p.settingsBaseline.linkRenames;
		const pending = [a.p.settingsDirty, a.p.settingsTimer, a.p.settingsWriting, a.p.settingsWriteAgain];
		const joined = extra || path === "hide and resume" || atReturn === 1;
		expect({ restart, baseline, pending, payloads, joined }).toEqual({
			restart: expected, baseline: expected, pending: [false, null, null, false],
			payloads: extra ? [[oldEdge], expected] : [expected], joined: true,
		});
	}]);
}

for (const issue of ["missing", "unreadable", "rejected read"]) {
	startupRetryRows.push([issue + " retains work for explicit retry", async () => {
		const { h, a } = await recoverRename();
		const before = h.disk();
		const failure = new Error("read refused");
		if (issue === "rejected read") a.load.mockRejectedValueOnce(failure);
		else a.load.mockResolvedValueOnce(issue === "missing" ? null : undefined);
		const rejected = await a.p.flushSettings().then(() => false, (e: unknown) => e === failure);
		await vi.advanceTimersByTimeAsync(4000);
		const requests = a.load.mock.calls.length;
		expect(h.writes).toHaveLength(0);
		expect(h.disk()).toBe(before);
		expect(a.p.settingsBaseline.linkRenames).toEqual([oldEdge]);
		await a.p.flushSettings();
		const restart = await h.reopen();
		for (const raw of h.writes) expect(JSON.parse(raw)).toMatchObject({ ...retryPeer, linkRenames: [oldEdge, firstEdge] });
		expect({ rejected, requests, restart, writes: h.writes.length, baseline: a.p.settingsBaseline.linkRenames }).toEqual({
			rejected: issue === "rejected read", requests: 6, restart: [oldEdge, firstEdge], writes: 1, baseline: [oldEdge, firstEdge],
		});
	}]);
}

for (const kind of ["own refresh", "peer after A", "divergent peer", "late stale refresh"]) {
	startupRetryRows.push([kind + " across acknowledgment", async () => {
		const { h, a } = await recoverRename();
		const base = h.disk();
		let ack!: () => void;
		const wait = new Promise<void>(resolve => { ack = resolve; });
		a.save.mockImplementationOnce(async (data: unknown) => { await a.send(data); await wait; });
		let finishRead!: (data: unknown) => void;
		const stale = kind === "late stale refresh";
		if (stale) a.load.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
		const refresh = stale ? a.p.onExternalSettingsChange() : undefined;
		await vi.advanceTimersByTimeAsync(2000);
		const sent = [oldEdge, firstEdge];
		expect(h.writes).toHaveLength(1);
		expect(JSON.parse(h.writes[0]!)).toMatchObject({ ...retryPeer, linkRenames: sent });
		expect(a.p.settingsBaseline.linkRenames).toEqual([oldEdge]);
		const diverged = kind === "divergent peer";
		const changed = diverged || kind === "peer after A";
		const peerEdge: RenamePair = diverged ? [firstEdge[0], "Notes/Other.md"] : ["Third.md", "Fourth.md"];
		const confirmed = changed ? [...(diverged ? [oldEdge] : sent), peerEdge] : sent;
		const latest = changed ? { savedViews: ["fresh"], otherSetting: { revision: 3 } } : retryPeer;
		if (changed) await h.device().send({ ...h.v.data.current, ...latest, linkRenames: confirmed });
		if (!stale) await a.p.onExternalSettingsChange();
		if (changed) await a.rename(secondEdge);
		expect(a.save).toHaveBeenCalledTimes(1);
		ack();
		await a.p.settingsWriting;
		if (stale) {
			finishRead(JSON.parse(base));
			await refresh;
		}
		if (!changed) await a.rename(secondEdge);
		await vi.advanceTimersByTimeAsync(4000);
		await a.p.settingsWriting;
		await a.p.flushSettings();
		const restart = await h.reopen();
		const expected = diverged ? confirmed : [...confirmed, secondEdge];
		const all = [sent, ...(changed ? [confirmed] : []), ...(diverged ? [] : [expected])];
		for (const raw of h.writes.slice(1)) expect(JSON.parse(raw)).toMatchObject(latest);
		const payloads = h.writes.map(raw => JSON.parse(raw).linkRenames);
		const baseline = a.p.settingsBaseline;
		expect({ restart, payloads, baseline: baseline.linkRenames, revision: baseline.otherSetting.revision }).toEqual({
			restart: expected, payloads: all, baseline: expected, revision: latest.otherSetting.revision,
		});
	}]);
}

startupRetryRows.push(["rejection after disk is never an acknowledgment", async () => {
	const { h, a } = await recoverRename();
	const fail = new Error("unconfirmed write");
	a.save.mockImplementationOnce(async (data: unknown) => { await a.send(data); throw fail; });
	const rejected = await a.p.flushSettings().then(() => false, (e: unknown) => e === fail);
	const pending = [a.p.settingsDirty, a.p.settingsBaseline.linkRenames];
	await a.p.onExternalSettingsChange();
	await a.rename(secondEdge);
	await vi.advanceTimersByTimeAsync(4000);
	await a.p.settingsWriting;
	const restart = await h.reopen();
	for (const raw of h.writes) expect(JSON.parse(raw)).toMatchObject({ ...retryPeer, linkRenames: [oldEdge, firstEdge] });
	expect({ rejected, pending, restart, writes: h.writes.length }).toEqual({
		rejected: true, pending: [true, [oldEdge]], restart: [oldEdge, firstEdge], writes: 1,
	});
}]);
it.each(startupRetryRows)("PDF startup retry: %s", async (_name, run) => { await run(); });

it("PDF startup retry: scheduled A reaches disk then rejects before B", async () => {
	const { h, a, idle } = await failedStartup();
	type Pending = { events: RenamePair[]; prefix?: string };
	const observed: { queue?: WeakMap<object, Pending> } = {};
	const get = WeakMap.prototype.get;
	let event: Promise<void>;
	try {
		WeakMap.prototype.get = function (this: WeakMap<object, Pending>, key: object) {
			const value = get.call(this, key);
			if (key === a.p && Array.isArray(value?.events) && "prefix" in value) observed.queue = this;
			return value;
		};
		event = a.rename(firstEdge);
	} finally {
		WeakMap.prototype.get = get;
	}
	await event;
	expect(WeakMap.prototype.get).toBe(get);
	const pending = () => observed.queue?.get(a.p);
	expect(pending()?.events).toEqual([firstEdge]);
	await idle();
	h.syncViews();
	await a.p.onExternalSettingsChange();
	const before = JSON.stringify(a.p.settingsBaseline);
	const sent = [oldEdge, firstEdge];
	const failure = new Error("scheduled send was not acknowledged");
	let release!: () => void;
	const wait = new Promise<void>(resolve => { release = resolve; });
	const errors = vi.spyOn(console, "error");
	a.save.mockImplementationOnce(async (data: unknown) => {
		await a.send(data);
		await wait;
		throw failure;
	});
	await vi.advanceTimersByTimeAsync(1999);
	expect(a.save).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(1);
	expect(a.save).toHaveBeenCalledTimes(1);
	expect(h.writes).toEqual([h.disk()]);
	expect(JSON.parse(h.disk())).toMatchObject({ ...retryPeer, linkRenames: sent });
	expect(JSON.stringify(a.p.settingsBaseline)).toBe(before);
	expect(pending()?.events).toEqual([firstEdge]);
	const rejection = expect(a.p.settingsWriting).rejects.toBe(failure);
	release();
	await rejection;
	await vi.advanceTimersByTimeAsync(0);
	expect(errors).toHaveBeenCalledWith("[handwriting] save settings", failure);
	errors.mockRestore();
	expect([a.p.settingsDirty, a.p.settingsWriting, a.p.settingsWriteAgain]).toEqual([true, null, false]);
	expect(JSON.stringify(a.p.settingsBaseline)).toBe(before);
	expect(a.p.settings.linkRenames).toEqual([oldEdge]);
	expect(pending()).toMatchObject({ prefix: JSON.stringify([oldEdge]), events: [firstEdge] });
	const after = h.disk();
	await a.p.onExternalSettingsChange();
	expect(pending()?.events).toEqual([firstEdge]);
	await a.rename(secondEdge);
	await vi.advanceTimersByTimeAsync(4000);
	await a.p.settingsWriting;
	expect(pending()?.events).toEqual([firstEdge, secondEdge]);
	expect(a.p.settingsBaseline).toMatchObject({ ...retryPeer, linkRenames: sent });
	expect(a.save).toHaveBeenCalledTimes(1);
	expect(h.disk()).toBe(after);
	expect(h.writes).toEqual([after]);
	expect(await h.reopen()).toEqual(sent);
	expect(pending()?.events).toEqual([firstEdge, secondEdge]);
});

for (const local of [false, true]) {
	it("PDF startup retry: two peer updates " + (local ? "with a local edit" : "without a local edit"), async () => {
		const { h, a, idle } = await failedStartup();
		type Pending = { events: RenamePair[]; attempt?: { acknowledged?: boolean } };
		const observed: { queue?: WeakMap<object, Pending> } = {};
		const get = WeakMap.prototype.get;
		let event: Promise<void>;
		try {
			WeakMap.prototype.get = function (this: WeakMap<object, Pending>, key: object) {
				const value = get.call(this, key);
				if (key === a.p && Array.isArray(value?.events) && "prefix" in value) observed.queue = this;
				return value;
			};
			event = a.rename(firstEdge);
		} finally {
			WeakMap.prototype.get = get;
		}
		expect(WeakMap.prototype.get).toBe(get);
		await event;
		await idle();
		const pending = () => observed.queue?.get(a.p);
		expect(pending()?.events).toEqual([firstEdge]);
		h.syncViews();
		await a.p.onExternalSettingsChange();
		const base = { ...retryPeer, linkRenames: [oldEdge] };
		expect(a.p.settingsBaseline).toMatchObject(base);
		expect(a.p.settings).toMatchObject(base);
		const peer = h.device();
		const early = { savedViews: ["third"], otherSetting: { revision: 3 }, linkRenames: [oldEdge] };
		await peer.send({ ...h.v.data.current, ...early });
		let ack!: () => void;
		const wait = new Promise<void>(resolve => { ack = resolve; });
		a.save.mockImplementationOnce(async (data: unknown) => { await a.send(data); await wait; });
		await vi.advanceTimersByTimeAsync(1999);
		expect(a.save).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		const sent = [oldEdge, firstEdge];
		expect(a.save).toHaveBeenCalledTimes(1);
		expect(JSON.parse(h.disk())).toMatchObject({ ...early, linkRenames: sent });
		expect(a.p.settingsBaseline).toMatchObject(base);
		expect(pending()?.events).toEqual([firstEdge]);
		expect(pending()?.attempt).toBeDefined();
		expect(pending()?.attempt?.acknowledged).toBeUndefined();
		if (local) a.p.settings.otherSetting.local = 7;
		const fresh = { savedViews: ["fourth"], otherSetting: { revision: 4 }, linkRenames: sent };
		await peer.send({ ...h.v.data.current, ...fresh });
		await a.p.onExternalSettingsChange();
		await a.rename(secondEdge);
		expect(a.p.settingsBaseline).toMatchObject(fresh);
		expect(pending()?.events).toEqual([firstEdge, secondEdge]);
		expect(pending()?.attempt?.acknowledged).toBeUndefined();
		expect(a.save).toHaveBeenCalledTimes(1);
		const select = (value: typeof fresh) => JSON.parse(JSON.stringify({
			savedViews: value.savedViews, otherSetting: value.otherSetting, linkRenames: value.linkRenames,
		}));
		const live = select(a.p.settings);
		const queued = a.p.settingsWriteAgain;
		ack();
		await a.p.settingsWriting;
		await vi.advanceTimersByTimeAsync(4000);
		await a.p.flushSettings();
		const restart = await h.reopen();
		const merged = { ...fresh, otherSetting: { revision: 4, ...(local ? { local: 7 } : {}) } };
		const final = { ...merged, linkRenames: [...sent, secondEdge] };
		const payloads = h.writes.map(raw => select(JSON.parse(raw)));
		expect({
			live, queued, payloads, restart, disk: select(JSON.parse(h.disk())),
			settings: select(a.p.settings), baseline: select(a.p.settingsBaseline),
			pending: pending(), dirty: a.p.settingsDirty, writer: a.p.settingsWriting,
			again: a.p.settingsWriteAgain, timer: a.p.settingsTimer, saves: a.save.mock.calls.length,
		}).toEqual({
			live: merged, queued: local,
			payloads: [early, { ...early, linkRenames: sent }, fresh, ...(local ? [merged] : []), final],
			restart: final.linkRenames, disk: final, settings: final, baseline: final,
			pending: undefined, dirty: false, writer: null, again: false, timer: null, saves: local ? 3 : 2,
		});
	});
}

import { applyInkSize, getInkSizeMult, persistInkSize, setInkSizeMult, setPersistInkSize } from "../inline/InkOverlay";

for (const reject of [false, true]) for (const reset of [false, true]) {
	const pick = reset ? "reset to one" : "keep two";
	it("PDF startup retry: pen " + pick + (reject ? " on rejection" : " on success"), async () => {
		const original = getInkSizeMult("pen");
		const persist = persistInkSize;
		try {
			const { h, a, idle } = await failedStartup();
			type Pending = { events: RenamePair[]; held?: boolean; attempt?: { acknowledged?: boolean } };
			const observed: { queue?: WeakMap<object, Pending> } = {};
			const get = WeakMap.prototype.get;
			let event: Promise<void>;
			try {
				WeakMap.prototype.get = function (this: WeakMap<object, Pending>, key: object) {
					const value = get.call(this, key);
					if (key === a.p && Array.isArray(value?.events) && "prefix" in value) observed.queue = this;
					return value;
				};
				event = a.rename(firstEdge);
			} finally {
				WeakMap.prototype.get = get;
			}
			expect(WeakMap.prototype.get).toBe(get);
			await event;
			await idle();
			const pending = () => observed.queue?.get(a.p);
			expect(pending()?.events).toEqual([firstEdge]);
			h.syncViews();
			await a.p.onExternalSettingsChange();
			const prior = [oldEdge], sent = [...prior, firstEdge], both = [...sent, secondEdge];
			const snapshot = (value: typeof a.p.settings) => ({
				views: [...value.savedViews], revision: value.otherSetting.revision,
				pen: value.inkSizes.pen, history: value.linkRenames.map((edge: RenamePair) => [...edge]),
			});
			const before = { views: ["remote"], revision: 2, pen: 1, history: prior };
			expect(snapshot(a.p.settingsBaseline)).toEqual(before);
			expect(snapshot(a.p.settings)).toEqual(before);
			expect(getInkSizeMult("pen")).toBe(1);
			const peer = h.device();
			await peer.send({ ...h.v.data.current, inkSizes: { ...a.p.settings.inkSizes },
				savedViews: ["third"], otherSetting: { revision: 3 } });
			let read!: () => void, ack!: () => void;
			const reading = new Promise<void>(resolve => { read = resolve; });
			const waiting = new Promise<void>(resolve => { ack = resolve; });
			const failure = new Error("startup pen write unconfirmed");
			a.load.mockImplementationOnce(async () => { await reading; return JSON.parse(h.disk()); });
			a.save.mockImplementationOnce(async (data: unknown) => {
				await a.send(data);
				await waiting;
				if (reject) throw failure;
			});
			await vi.advanceTimersByTimeAsync(1999);
			expect(a.save).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(a.p.settingsReading).toBe(true);
			const writer = a.p.settingsWriting;
			expect(writer).toBeInstanceOf(Promise);
			const errors = vi.spyOn(console, "error");
			applyInkSize("pen", 2);
			expect(a.p.settings.inkSizes.pen).toBe(2);
			expect(a.p.settingsWriteAgain).toBe(true);
			expect(a.save).not.toHaveBeenCalled();
			read();
			await vi.advanceTimersByTimeAsync(0);
			const third = { views: ["third"], revision: 3, pen: 1, history: prior };
			const dispatched = { ...third, pen: 2, history: sent };
			expect(h.writes.map(raw => snapshot(JSON.parse(raw)))).toEqual([third, dispatched]);
			expect(snapshot(a.p.settingsBaseline)).toEqual(before);
			expect(pending()?.events).toEqual([firstEdge]);
			const attempt = pending()?.attempt;
			expect(attempt).toBeDefined();
			if (reset) applyInkSize("pen", 1);
			const pen = reset ? 1 : 2;
			expect([a.p.settings.inkSizes.pen, getInkSizeMult("pen")]).toEqual([pen, pen]);
			expect(a.p.settingsWriting).toBe(writer);
			expect(a.p.settingsWriteAgain).toBe(true);
			expect(snapshot(a.p.settingsBaseline)).toEqual(before);
			await peer.send({ ...h.v.data.current, savedViews: ["fourth"], otherSetting: { revision: 4 } });
			const fresh = { ...dispatched, views: ["fourth"], revision: 4 };
			expect(snapshot(JSON.parse(h.disk()))).toEqual(fresh);
			await a.p.onExternalSettingsChange();
			const immediate = { settings: snapshot(a.p.settings), active: getInkSizeMult("pen") };
			expect(snapshot(a.p.settingsBaseline)).toEqual(fresh);
			await a.rename(secondEdge);
			expect(pending()?.events).toEqual([firstEdge, secondEdge]);
			expect(pending()?.attempt).toBe(attempt);
			expect(attempt?.acknowledged).toBeUndefined();
			expect(a.save).toHaveBeenCalledTimes(1);
			const completion = reject ? expect(writer).rejects.toBe(failure) : writer;
			ack();
			await completion;
			await vi.advanceTimersByTimeAsync(4000);
			if (reject) {
				expect(errors).toHaveBeenCalledWith("[handwriting] save settings", failure);
				expect(errors).toHaveBeenCalledWith("[handwriting] save the ink size", failure);
				expect(pending()?.attempt).toBe(attempt);
				expect(attempt?.acknowledged).toBeUndefined();
				expect(pending()?.held).toBe(true);
			} else {
				await a.p.flushSettings();
				expect(errors).not.toHaveBeenCalled();
				expect(attempt?.acknowledged).toBe(true);
				expect(pending()).toBeUndefined();
			}
			errors.mockRestore();
			const latest = { ...fresh, pen };
			const final = { ...latest, history: both };
			const durable = reject ? fresh : final;
			const restart = await h.reopen();
			const reloaded = snapshot(h.device().p.settings);
			expect({
				immediate, live: snapshot(a.p.settings), active: getInkSizeMult("pen"),
				payloads: h.writes.map(raw => snapshot(JSON.parse(raw))), saves: a.save.mock.calls.length,
				baseline: snapshot(a.p.settingsBaseline), disk: snapshot(JSON.parse(h.disk())), reloaded, restart,
				pending: pending()?.events, dirty: a.p.settingsDirty, again: a.p.settingsWriteAgain,
				timer: a.p.settingsTimer, writing: a.p.settingsWriting, attempts: h.v.adapter.writeAttempts,
			}).toEqual({
				immediate: { settings: latest, active: pen }, live: reject ? latest : final, active: pen,
				payloads: [third, dispatched, fresh, ...(reject ? [] : [latest, final])], saves: reject ? 1 : 3,
				baseline: durable, disk: durable, reloaded: durable, restart: durable.history,
				pending: reject ? [firstEdge, secondEdge] : undefined, dirty: reject, again: false,
				timer: null, writing: null, attempts: 0,
			});
		} finally {
			setPersistInkSize(persist);
			setInkSizeMult("pen", original);
		}
	});
}

for (const order of ["success", "rejection", "reread"]) for (const choice of ["keep", "reset", "adopt"]) {
	if (order === "reread" && choice === "adopt") continue;
	it("PDF startup retry: prewrite " + order + " " + choice, async () => {
		const reject = order === "rejection", notify = order !== "reread";
		const reset = choice === "reset", adopt = choice === "adopt";
		const original = getInkSizeMult("pen");
		const persist = persistInkSize;
		try {
			const { h, a, idle } = await failedStartup();
			type Pending = { events: RenamePair[]; held?: boolean; attempt?: { acknowledged?: boolean } };
			const observed: { queue?: WeakMap<object, Pending> } = {};
			const get = WeakMap.prototype.get;
			let event: Promise<void>;
			try {
				WeakMap.prototype.get = function (this: WeakMap<object, Pending>, key: object) {
					const value = get.call(this, key);
					if (key === a.p && Array.isArray(value?.events) && "prefix" in value) observed.queue = this;
					return value;
				};
				event = a.rename(firstEdge);
			} finally {
				WeakMap.prototype.get = get;
			}
			expect(WeakMap.prototype.get).toBe(get);
			await event;
			await idle();
			const pending = () => observed.queue?.get(a.p);
			expect(pending()?.events).toEqual([firstEdge]);
			h.syncViews();
			if (adopt) h.v.data.current = { ...h.v.data.current,
				inkSizes: { ...a.p.settings.inkSizes, pen: 2 } };
			await a.p.onExternalSettingsChange();
			const prior = [oldEdge], sent = [...prior, firstEdge], both = [...sent, secondEdge];
			const snapshot = (value: typeof a.p.settings) => ({
				views: [...value.savedViews], revision: value.otherSetting.revision,
				pen: value.inkSizes.pen, history: value.linkRenames.map((edge: RenamePair) => [...edge]),
			});
			const before = { views: ["remote"], revision: 2, pen: adopt ? 2 : 1, history: prior };
			expect(snapshot(a.p.settingsBaseline)).toEqual(before);
			expect(snapshot(a.p.settings)).toEqual(before);
			expect(getInkSizeMult("pen")).toBe(before.pen);
			const peer = h.device();
			await peer.send({ ...h.v.data.current, inkSizes: { ...a.p.settings.inkSizes },
				savedViews: ["third"], otherSetting: { revision: 3 } });
			let release!: () => void;
			const prewrite = new Promise<void>(resolve => { release = resolve; });
			let issued = "";
			let read!: () => void, ack!: () => void;
			const reading = new Promise<void>(resolve => { read = resolve; });
			const waiting = new Promise<void>(resolve => { ack = resolve; });
			const failure = new Error("startup pen write unconfirmed");
			a.load.mockImplementationOnce(async () => { await reading; return JSON.parse(h.disk()); });
			a.save.mockImplementationOnce(async (data: unknown) => {
				issued = JSON.stringify(data);
				await prewrite;
				await a.send(data);
				await waiting;
				if (reject) throw failure;
			});
			await vi.advanceTimersByTimeAsync(1999);
			expect(a.save).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(a.p.settingsReading).toBe(true);
			const writer = a.p.settingsWriting;
			expect(writer).toBeInstanceOf(Promise);
			const errors = vi.spyOn(console, "error");
			applyInkSize("pen", 2);
			expect(a.p.settings.inkSizes.pen).toBe(2);
			expect(a.p.settingsWriteAgain).toBe(true);
			expect(a.save).not.toHaveBeenCalled();
			read();
			await vi.advanceTimersByTimeAsync(0);
			const third = { views: ["third"], revision: 3, pen: before.pen, history: prior };
			const dispatched = { ...third, pen: 2, history: sent };
			expect(a.save).toHaveBeenCalledTimes(1);
			expect(snapshot(JSON.parse(issued))).toEqual(dispatched);
			expect(h.writes.map(raw => snapshot(JSON.parse(raw)))).toEqual([third]);
			expect(snapshot(JSON.parse(h.disk()))).toEqual(third);
			expect(snapshot(a.p.settingsBaseline)).toEqual(before);
			expect(pending()?.events).toEqual([firstEdge]);
			const attempt = pending()?.attempt;
			expect(attempt).toBeDefined();
			if (reset) applyInkSize("pen", 1);
			const pen = reset ? 1 : 2;
			expect([a.p.settings.inkSizes.pen, getInkSizeMult("pen")]).toEqual([pen, pen]);
			expect(a.p.settingsWriting).toBe(writer);
			expect(a.p.settingsWriteAgain).toBe(true);
			expect(snapshot(a.p.settingsBaseline)).toEqual(before);
			if (adopt) await peer.send({ ...h.v.data.current, inkSizes: { ...a.p.settings.inkSizes, pen: 1 } });
			const base = { ...third, pen: 1 };
			const initial = adopt ? [third, base] : [third];
			await a.p.onExternalSettingsChange();
			const first = adopt ? 1 : pen;
			expect(snapshot(a.p.settings)).toEqual({ ...base, pen: first });
			expect(getInkSizeMult("pen")).toBe(first);
			expect(snapshot(a.p.settingsBaseline)).toEqual(base);
			expect(snapshot(JSON.parse(h.disk()))).toEqual(base);
			expect(h.writes.map(raw => snapshot(JSON.parse(raw)))).toEqual(initial);
			expect(pending()?.attempt).toBe(attempt);
			expect(pending()?.events).toEqual([firstEdge]);
			expect(attempt?.acknowledged).toBeUndefined();
			expect(a.p.settingsWriteAgain).toBe(true);
			expect(a.p.settingsWriting).toBe(writer);
			release();
			await vi.advanceTimersByTimeAsync(0);
			expect(h.disk()).toBe(issued);
			expect(h.writes.map(raw => snapshot(JSON.parse(raw)))).toEqual([...initial, dispatched]);
			expect(snapshot(a.p.settingsBaseline)).toEqual(base);
			expect(attempt?.acknowledged).toBeUndefined();
			await peer.send({ ...h.v.data.current, savedViews: ["fourth"], otherSetting: { revision: 4 } });
			const fresh = { ...dispatched, views: ["fourth"], revision: 4 };
			expect(snapshot(JSON.parse(h.disk()))).toEqual(fresh);
			if (notify) await a.p.onExternalSettingsChange();
			const immediate = { settings: snapshot(a.p.settings), active: getInkSizeMult("pen") };
			expect(snapshot(a.p.settingsBaseline)).toEqual(notify ? fresh : base);
			expect(snapshot(JSON.parse(h.disk()))).toEqual(fresh);
			const calls = a.load.mock.calls.length;
			await a.rename(secondEdge);
			expect(pending()?.events).toEqual([firstEdge, secondEdge]);
			expect(pending()?.attempt).toBe(attempt);
			expect(attempt?.acknowledged).toBeUndefined();
			expect(a.save).toHaveBeenCalledTimes(1);
			const completion = reject ? expect(writer).rejects.toBe(failure) : writer;
			ack();
			await completion;
			await vi.advanceTimersByTimeAsync(4000);
			if (reject) {
				expect(errors).toHaveBeenCalledWith("[handwriting] save settings", failure);
				expect(errors).toHaveBeenCalledWith("[handwriting] save the ink size", failure);
				expect(pending()?.attempt).toBe(attempt);
				expect(attempt?.acknowledged).toBeUndefined();
				expect(pending()?.held).toBe(true);
			} else {
				await a.p.flushSettings();
				expect(errors).not.toHaveBeenCalled();
				expect(attempt?.acknowledged).toBe(true);
				expect(pending()).toBeUndefined();
			}
			errors.mockRestore();
			if (!reject) expect(a.load.mock.calls.length).toBeGreaterThan(calls);
			const latest = { ...fresh, pen };
			const final = { ...latest, history: both };
			const durable = reject ? fresh : final;
			const restart = await h.reopen();
			const reloaded = snapshot(h.device().p.settings);
			expect({
				immediate, live: snapshot(a.p.settings), active: getInkSizeMult("pen"),
				payloads: h.writes.map(raw => snapshot(JSON.parse(raw))), saves: a.save.mock.calls.length,
				baseline: snapshot(a.p.settingsBaseline), disk: snapshot(JSON.parse(h.disk())), reloaded, restart,
				pending: pending()?.events, dirty: a.p.settingsDirty, again: a.p.settingsWriteAgain,
				timer: a.p.settingsTimer, writing: a.p.settingsWriting, attempts: h.v.adapter.writeAttempts,
			}).toEqual({
				immediate: { settings: notify ? latest : { ...base, pen }, active: pen },
				live: reject ? latest : final, active: pen,
				payloads: [...initial, dispatched, fresh, ...(reject ? [] : [latest, final])], saves: reject ? 1 : 3,
				baseline: durable, disk: durable, reloaded: durable, restart: durable.history,
				pending: reject ? [firstEdge, secondEdge] : undefined, dirty: reject, again: false,
				timer: null, writing: null, attempts: 0,
			});
		} finally {
			setPersistInkSize(persist);
			setInkSizeMult("pen", original);
		}
	});
}

for (const reset of [false, true]) {
	it("PDF startup retry: rejection flush " + (reset ? "reset" : "keep"), async () => {
		const original = getInkSizeMult("pen");
		const persist = persistInkSize;
		try {
			const { h, a, idle } = await failedStartup();
			type Pending = { events: RenamePair[]; held?: boolean; attempt?: { acknowledged?: boolean } };
			const observed: { queue?: WeakMap<object, Pending> } = {};
			const get = WeakMap.prototype.get;
			let event: Promise<void>;
			try {
				WeakMap.prototype.get = function (this: WeakMap<object, Pending>, key: object) {
					const value = get.call(this, key);
					if (key === a.p && Array.isArray(value?.events) && "prefix" in value) observed.queue = this;
					return value;
				};
				event = a.rename(firstEdge);
			} finally {
				WeakMap.prototype.get = get;
			}
			expect(WeakMap.prototype.get).toBe(get);
			await event;
			await idle();
			const pending = () => observed.queue?.get(a.p);
			expect(pending()?.events).toEqual([firstEdge]);
			h.syncViews();
			await a.p.onExternalSettingsChange();
			const prior = [oldEdge], sent = [...prior, firstEdge];
			const snapshot = (value: typeof a.p.settings) => ({
				views: [...value.savedViews], revision: value.otherSetting.revision,
				pen: value.inkSizes.pen, history: value.linkRenames.map((edge: RenamePair) => [...edge]),
			});
			const before = { views: ["remote"], revision: 2, pen: 1, history: prior };
			expect(snapshot(a.p.settingsBaseline)).toEqual(before);
			expect(snapshot(a.p.settings)).toEqual(before);
			expect(getInkSizeMult("pen")).toBe(before.pen);
			const peer = h.device();
			await peer.send({ ...h.v.data.current, inkSizes: { ...a.p.settings.inkSizes },
				savedViews: ["third"], otherSetting: { revision: 3 } });
			let release!: () => void;
			const prewrite = new Promise<void>(resolve => { release = resolve; });
			let issued = "";
			let read!: () => void, ack!: () => void;
			const reading = new Promise<void>(resolve => { read = resolve; });
			const waiting = new Promise<void>(resolve => { ack = resolve; });
			const failure = new Error("startup pen write unconfirmed");
			a.load.mockImplementationOnce(async () => { await reading; return JSON.parse(h.disk()); });
			a.save.mockImplementationOnce(async (data: unknown) => {
				issued = JSON.stringify(data);
				await prewrite;
				await a.send(data);
				await waiting;
				throw failure;
			});
			await vi.advanceTimersByTimeAsync(1999);
			expect(a.save).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(a.p.settingsReading).toBe(true);
			const writer = a.p.settingsWriting;
			expect(writer).toBeInstanceOf(Promise);
			const errors = vi.spyOn(console, "error");
			applyInkSize("pen", 2);
			expect(a.p.settings.inkSizes.pen).toBe(2);
			expect(a.p.settingsWriteAgain).toBe(true);
			expect(a.save).not.toHaveBeenCalled();
			read();
			await vi.advanceTimersByTimeAsync(0);
			const third = { views: ["third"], revision: 3, pen: before.pen, history: prior };
			const dispatched = { ...third, pen: 2, history: sent };
			expect(a.save).toHaveBeenCalledTimes(1);
			expect(snapshot(JSON.parse(issued))).toEqual(dispatched);
			expect(h.writes.map(raw => snapshot(JSON.parse(raw)))).toEqual([third]);
			expect(snapshot(JSON.parse(h.disk()))).toEqual(third);
			expect(snapshot(a.p.settingsBaseline)).toEqual(before);
			expect(pending()?.events).toEqual([firstEdge]);
			const attempt = pending()?.attempt;
			expect(attempt).toBeDefined();
			if (reset) applyInkSize("pen", 1);
			const pen = reset ? 1 : 2;
			expect([a.p.settings.inkSizes.pen, getInkSizeMult("pen")]).toEqual([pen, pen]);
			expect(a.p.settingsWriting).toBe(writer);
			expect(a.p.settingsWriteAgain).toBe(true);
			expect(snapshot(a.p.settingsBaseline)).toEqual(before);
			const base = { ...third, pen: 1 };
			const initial = [third];
			await a.p.onExternalSettingsChange();
			const first = pen;
			expect(snapshot(a.p.settings)).toEqual({ ...base, pen: first });
			expect(getInkSizeMult("pen")).toBe(first);
			expect(snapshot(a.p.settingsBaseline)).toEqual(base);
			expect(snapshot(JSON.parse(h.disk()))).toEqual(base);
			expect(h.writes.map(raw => snapshot(JSON.parse(raw)))).toEqual(initial);
			expect(pending()?.attempt).toBe(attempt);
			expect(pending()?.events).toEqual([firstEdge]);
			expect(attempt?.acknowledged).toBeUndefined();
			expect(a.p.settingsWriteAgain).toBe(true);
			expect(a.p.settingsWriting).toBe(writer);
			release();
			await vi.advanceTimersByTimeAsync(0);
			expect(h.disk()).toBe(issued);
			expect(h.writes.map(raw => snapshot(JSON.parse(raw)))).toEqual([...initial, dispatched]);
			expect(snapshot(a.p.settingsBaseline)).toEqual(base);
			expect(attempt?.acknowledged).toBeUndefined();
			await peer.send({ ...h.v.data.current, savedViews: ["fourth"], otherSetting: { revision: 4 } });
			const fresh = { ...dispatched, views: ["fourth"], revision: 4 };
			expect(snapshot(JSON.parse(h.disk()))).toEqual(fresh);
			await a.rename(secondEdge);
			expect(pending()?.events).toEqual([firstEdge, secondEdge]);
			expect(pending()?.attempt).toBe(attempt);
			expect(attempt?.acknowledged).toBeUndefined();
			expect(a.save).toHaveBeenCalledTimes(1);
			const completion = expect(writer).rejects.toBe(failure);
			ack();
			await completion;
			await vi.advanceTimersByTimeAsync(4000);
			expect(errors).toHaveBeenCalledWith("[handwriting] save settings", failure);
			expect(errors).toHaveBeenCalledWith("[handwriting] save the ink size", failure);
			expect(pending()?.attempt).toBe(attempt);
			expect(attempt?.acknowledged).toBeUndefined();
			expect(pending()?.held).toBe(true);
			errors.mockRestore();
			expect(pending()?.events).toEqual([firstEdge, secondEdge]);
			expect(snapshot(a.p.settings)).toEqual({ ...base, pen });
			expect(getInkSizeMult("pen")).toBe(pen);
			expect(snapshot(a.p.settingsBaseline)).toEqual(base);
			expect(snapshot(JSON.parse(h.disk()))).toEqual(fresh);
			expect(h.writes.map(raw => snapshot(JSON.parse(raw)))).toEqual([third, dispatched, fresh]);
			expect(a.p.settingsDirty).toBe(true);
			expect(a.p.settingsWriting).toBeNull();
			expect(a.p.settingsWriteAgain).toBe(false);
			expect(a.save).toHaveBeenCalledTimes(1);
			const calls = a.load.mock.calls.length;
			await a.p.flushSettings();
			expect(a.load).toHaveBeenCalledTimes(calls + 1);
			expect(pending()?.attempt).toBe(attempt);
			expect(attempt?.acknowledged).toBeUndefined();
			expect(pending()?.held).toBe(true);
			const latest = { ...fresh, pen };
			const restart = await h.reopen();
			const reloaded = snapshot(h.device().p.settings);
			expect({
				live: snapshot(a.p.settings), active: getInkSizeMult("pen"),
				payloads: h.writes.map(raw => snapshot(JSON.parse(raw))), saves: a.save.mock.calls.length,
				baseline: snapshot(a.p.settingsBaseline), disk: snapshot(JSON.parse(h.disk())), reloaded, restart,
				pending: pending()?.events, dirty: a.p.settingsDirty, again: a.p.settingsWriteAgain,
				timer: a.p.settingsTimer, writing: a.p.settingsWriting, attempts: h.v.adapter.writeAttempts,
			}).toEqual({
				live: latest, active: pen,
				payloads: [third, dispatched, fresh, latest], saves: 2,
				baseline: latest, disk: latest, reloaded: latest, restart: sent,
				pending: [firstEdge, secondEdge], dirty: false, again: false,
				timer: null, writing: null, attempts: 0,
			});
		} finally {
			setPersistInkSize(persist);
			setInkSizeMult("pen", original);
		}
	});
}

for (const order of ["current", "overlap", "replaced refresh", "unreadable", "rejected", "pending", "batch", "attempt", "repeat"]) {
	for (const reset of [false, true]) {
		it("PDF startup retry: held read " + order + (reset ? " reset" : " keep"), async () => {
			const original = getInkSizeMult("pen");
			const persist = persistInkSize;
			try {
				const { h, a, idle } = await failedStartup();
				type Pending = { events: RenamePair[]; held?: boolean; attempt?: { acknowledged?: boolean } };
				const observed: { queue?: WeakMap<object, Pending> } = {};
				const get = WeakMap.prototype.get;
				let event: Promise<void>;
				try {
					WeakMap.prototype.get = function (this: WeakMap<object, Pending>, key: object) {
						const value = get.call(this, key);
						if (key === a.p && Array.isArray(value?.events) && "prefix" in value) observed.queue = this;
						return value;
					};
					event = a.rename(firstEdge);
				} finally {
					WeakMap.prototype.get = get;
				}
				expect(WeakMap.prototype.get).toBe(get);
				await event;
				await idle();
				const pending = () => observed.queue?.get(a.p);
				expect(pending()?.events).toEqual([firstEdge]);
				h.syncViews();
				await a.p.onExternalSettingsChange();
				const prior = [oldEdge], sent = [...prior, firstEdge];
				const snapshot = (value: typeof a.p.settings) => ({
					views: [...value.savedViews], revision: value.otherSetting.revision,
					pen: value.inkSizes.pen, history: value.linkRenames.map((edge: RenamePair) => [...edge]),
				});
				const before = { views: ["remote"], revision: 2, pen: 1, history: prior };
				expect(snapshot(a.p.settingsBaseline)).toEqual(before);
				expect(snapshot(a.p.settings)).toEqual(before);
				expect(getInkSizeMult("pen")).toBe(before.pen);
				const peer = h.device();
				await peer.send({ ...h.v.data.current, inkSizes: { ...a.p.settings.inkSizes },
					savedViews: ["third"], otherSetting: { revision: 3 } });
				let release!: () => void;
				const prewrite = new Promise<void>(resolve => { release = resolve; });
				let issued = "";
				let read!: () => void, ack!: () => void;
				const reading = new Promise<void>(resolve => { read = resolve; });
				const waiting = new Promise<void>(resolve => { ack = resolve; });
				const failure = new Error("startup pen write unconfirmed");
				a.load.mockImplementationOnce(async () => { await reading; return JSON.parse(h.disk()); });
				a.save.mockImplementationOnce(async (data: unknown) => {
					issued = JSON.stringify(data);
					await prewrite;
					await a.send(data);
					await waiting;
					throw failure;
				});
				await vi.advanceTimersByTimeAsync(1999);
				expect(a.save).not.toHaveBeenCalled();
				await vi.advanceTimersByTimeAsync(1);
				expect(a.p.settingsReading).toBe(true);
				const writer = a.p.settingsWriting;
				expect(writer).toBeInstanceOf(Promise);
				const errors = vi.spyOn(console, "error");
				applyInkSize("pen", 2);
				expect(a.p.settings.inkSizes.pen).toBe(2);
				expect(a.p.settingsWriteAgain).toBe(true);
				expect(a.save).not.toHaveBeenCalled();
				read();
				await vi.advanceTimersByTimeAsync(0);
				const third = { views: ["third"], revision: 3, pen: before.pen, history: prior };
				const dispatched = { ...third, pen: 2, history: sent };
				expect(a.save).toHaveBeenCalledTimes(1);
				expect(snapshot(JSON.parse(issued))).toEqual(dispatched);
				expect(h.writes.map(raw => snapshot(JSON.parse(raw)))).toEqual([third]);
				expect(snapshot(JSON.parse(h.disk()))).toEqual(third);
				expect(snapshot(a.p.settingsBaseline)).toEqual(before);
				expect(pending()?.events).toEqual([firstEdge]);
				const attempt = pending()?.attempt;
				expect(attempt).toBeDefined();
				if (reset) applyInkSize("pen", 1);
				const pen = reset ? 1 : 2;
				expect([a.p.settings.inkSizes.pen, getInkSizeMult("pen")]).toEqual([pen, pen]);
				expect(a.p.settingsWriting).toBe(writer);
				expect(a.p.settingsWriteAgain).toBe(true);
				expect(snapshot(a.p.settingsBaseline)).toEqual(before);
				const base = { ...third, pen: 1 };
				const initial = [third];
				await a.p.onExternalSettingsChange();
				const first = pen;
				expect(snapshot(a.p.settings)).toEqual({ ...base, pen: first });
				expect(getInkSizeMult("pen")).toBe(first);
				expect(snapshot(a.p.settingsBaseline)).toEqual(base);
				expect(snapshot(JSON.parse(h.disk()))).toEqual(base);
				expect(h.writes.map(raw => snapshot(JSON.parse(raw)))).toEqual(initial);
				expect(pending()?.attempt).toBe(attempt);
				expect(pending()?.events).toEqual([firstEdge]);
				expect(attempt?.acknowledged).toBeUndefined();
				expect(a.p.settingsWriteAgain).toBe(true);
				expect(a.p.settingsWriting).toBe(writer);
				release();
				await vi.advanceTimersByTimeAsync(0);
				expect(h.disk()).toBe(issued);
				expect(h.writes.map(raw => snapshot(JSON.parse(raw)))).toEqual([...initial, dispatched]);
				expect(snapshot(a.p.settingsBaseline)).toEqual(base);
				expect(attempt?.acknowledged).toBeUndefined();
				await a.rename(secondEdge);
				expect(pending()?.events).toEqual([firstEdge, secondEdge]);
				expect(pending()?.attempt).toBe(attempt);
				expect(attempt?.acknowledged).toBeUndefined();
				expect(a.save).toHaveBeenCalledTimes(1);
				const completion = expect(writer).rejects.toBe(failure);
				ack();
				await completion;
				await vi.advanceTimersByTimeAsync(4000);
				expect(errors).toHaveBeenCalledWith("[handwriting] save settings", failure);
				expect(errors).toHaveBeenCalledWith("[handwriting] save the ink size", failure);
				expect(pending()?.attempt).toBe(attempt);
				expect(attempt?.acknowledged).toBeUndefined();
				expect(pending()?.held).toBe(true);
				errors.mockRestore();
				expect(pending()?.events).toEqual([firstEdge, secondEdge]);
				expect(snapshot(a.p.settings)).toEqual({ ...base, pen });
				expect(getInkSizeMult("pen")).toBe(pen);
				expect(snapshot(a.p.settingsBaseline)).toEqual(base);
				expect(snapshot(JSON.parse(h.disk()))).toEqual(dispatched);
				expect(h.writes.map(raw => snapshot(JSON.parse(raw)))).toEqual([third, dispatched]);
				expect(a.p.settingsDirty).toBe(true);
				expect(a.p.settingsWriting).toBeNull();
				expect(a.p.settingsWriteAgain).toBe(false);
				expect(a.save).toHaveBeenCalledTimes(1);
				const calls = a.load.mock.calls.length;

				const queue = pending()!;
				const fresh = { ...dispatched, views: ["fourth"], revision: 4 };
				const latest = { ...fresh, pen };
				const update = () => peer.send({ ...h.v.data.current, savedViews: ["fourth"], otherSetting: { revision: 4 } });
				const adopted: ReturnType<typeof snapshot>[] = [];
				const take = a.p.takeMergedSettings.bind(a.p);
				vi.spyOn(a.p, "takeMergedSettings").mockImplementation((data: typeof a.p.settings) => {
					adopted.push(snapshot(data));
					take(data);
				});
				const payloads = () => h.writes.map(raw => snapshot(JSON.parse(raw)));
				const settled = () => ({
					live: snapshot(a.p.settings), active: getInkSizeMult("pen"),
					baseline: snapshot(a.p.settingsBaseline), disk: snapshot(JSON.parse(h.disk())),
					adopted: [...adopted], payloads: payloads(), saves: a.save.mock.calls.length,
					pending: pending()?.events, held: pending()?.held, ack: pending()?.attempt?.acknowledged,
					dirty: a.p.settingsDirty, again: a.p.settingsWriteAgain, reading: a.p.settingsReading,
					timer: a.p.settingsTimer, writing: a.p.settingsWriting, attempts: h.v.adapter.writeAttempts,
				});
				const idleState = {
					active: pen, pending: [firstEdge, secondEdge], held: true, ack: undefined, again: false,
					reading: false, timer: null, writing: null, attempts: 0,
				};
				if (order === "current") await update();
				let resume!: () => void;
				const pause = new Promise<void>(resolve => { resume = resolve; });
				const captured = h.disk();
				a.load.mockImplementationOnce(async () => { await pause; return JSON.parse(captured); });
				const saving = a.p.flushSettings();
				expect(a.load).toHaveBeenCalledTimes(calls + 1);
				expect(a.p.settingsReading).toBe(true);
				expect(snapshot(JSON.parse(captured))).toEqual(order === "current" ? fresh : dispatched);
				let endRefresh!: () => void;
				const block = new Promise<void>(resolve => { endRefresh = resolve; });
				let refresh: Promise<void> | undefined;
				if (order === "replaced refresh") {
					a.load.mockImplementationOnce(async () => { await block; return JSON.parse(captured); });
					refresh = a.p.onExternalSettingsChange();
				}
				if (order !== "current") await update();
				const newer = order === "overlap" || order === "replaced refresh" || order === "repeat";
				if (newer) {
					await a.p.onExternalSettingsChange();
					endRefresh();
					await refresh;
				} else if (order === "unreadable") {
					a.load.mockResolvedValueOnce(undefined);
					await a.p.onExternalSettingsChange();
				} else if (order === "rejected") {
					const error = new Error("held external read");
					a.load.mockRejectedValueOnce(error);
					await expect(a.p.onExternalSettingsChange()).rejects.toBe(error);
				} else if (order === "pending") {
					a.load.mockImplementationOnce(async () => { await block; return null; });
					refresh = a.p.onExternalSettingsChange();
				} else if (order === "batch") {
					observed.queue!.set(a.p, { ...queue });
				} else if (order === "attempt") {
					queue.attempt = { ...attempt };
				}
				expect(snapshot(a.p.settings)).toEqual(newer ? latest : { ...base, pen });
				expect(getInkSizeMult("pen")).toBe(pen);
				expect(snapshot(a.p.settingsBaseline)).toEqual(newer ? fresh : base);
				expect(adopted).toEqual(newer ? [latest] : []);
				expect(payloads()).toEqual([third, dispatched, fresh]);
				expect(a.save).toHaveBeenCalledTimes(1);
				expect(pending()?.events).toEqual([firstEdge, secondEdge]);
				expect(pending()?.attempt?.acknowledged).toBeUndefined();
				const reads = a.load.mock.calls.length;
				if (order === "repeat") {
					a.load.mockImplementationOnce(async () => {
						const copy = JSON.parse(h.disk());
						await a.p.onExternalSettingsChange();
						return copy;
					});
				}
				resume();
				await saving;
				endRefresh();
				await refresh;
				await vi.advanceTimersByTimeAsync(4000);
				const uncertain = order !== "current" && (!newer || order === "repeat");
				const repeats = newer && !reset && !uncertain ? 2 : 1;
				const sends = Array.from({ length: repeats }, () => latest);
				const done = {
					...idleState, live: latest, baseline: latest, disk: latest, dirty: false,
					adopted: [...(newer ? [latest] : []), ...sends],
					payloads: [third, dispatched, fresh, ...sends], saves: 1 + repeats,
				};
				const deferred = {
					...idleState, live: newer ? latest : { ...base, pen }, baseline: newer ? fresh : base,
					disk: fresh, dirty: true, adopted: newer ? [latest, latest] : [],
					payloads: [third, dispatched, fresh], saves: 1,
				};
				expect(settled()).toEqual(uncertain ? deferred : done);
				expect(a.load.mock.calls.length - reads).toBe(order === "repeat" ? 2 : newer ? repeats : 0);
				if (order === "batch") observed.queue!.set(a.p, queue);
				if (order === "attempt") queue.attempt = attempt;
				expect(pending()).toBe(queue);
				expect(pending()?.attempt).toBe(attempt);
				if (uncertain) {
					const beforeRetry = a.load.mock.calls.length;
					await a.p.flushSettings();
					expect(a.load).toHaveBeenCalledTimes(beforeRetry + 1);
					expect(settled()).toEqual({ ...done, adopted: [...deferred.adopted, latest] });
				}
				expect(pending()?.attempt).toBe(attempt);
				expect(attempt?.acknowledged).toBeUndefined();
				expect(await h.reopen()).toEqual(sent);
				expect(snapshot(h.device().p.settings)).toEqual(latest);
				expect(h.v.adapter.writeAttempts).toBe(0);
			} finally {
				setPersistInkSize(persist);
				setInkSizeMult("pen", original);
			}
		});
	}
}

function checkParents(s: Session, id: string) {
	const store = s.pdfStore as unknown as { byId: Map<string, { linkHistory?: { parents: Map<string, string> } }> };
	const parents = store.byId.get(id)!.linkHistory!.parents;
	for (const first of parents.keys()) {
		const seen = new Set<string>();
		for (let next: string | undefined = first; next !== undefined; next = parents.get(next)) {
			expect(seen.has(next), "a piece cannot be its own ancestor").toBe(false);
			seen.add(next);
		}
	}
}

async function erasePanes(initial: InkStroke[]) {
	const v = vault(), s = session(v), pane = await openPane(s), peer = await openPane(s);
	const id = idOf(s, pane);
	expect(idOf(s, peer)).toBe(id);
	for (const stroke of initial) s.pdfStore.commit(id, stroke);
	const live = () => [...s.pdfStore.strokes(id)];
	const packed = (strokes: InkStroke[]) => JSON.parse(serializePage(paper(id, strokes))).strokes;
	const check = async (stage: string, expected: InkStroke[], links: PdfLink[] = []) => {
		await vi.runAllTimersAsync();
		await s.store.flush();
		const bytes = v.adapter.files.get(s.store.path(id))!;
		const file = JSON.parse(bytes);
		const reopened = session(v);
		await reopened.pdfStore.ensureLoaded(id);
		const loaded = [...reopened.pdfStore.strokes(id)];
		const expectedIds = ids(expected);
		const visible = links.map(link => ({
			...link, strokeIds: link.strokeIds.filter(member => expectedIds.includes(member)),
		})).filter(link => link.strokeIds.length > 0);
		expect.soft(ids(live()), stage + " in both panes").toEqual(expectedIds);
		expect.soft(ids(file.strokes), stage + " saved order").toEqual(expectedIds);
		expect.soft(file.strokes, stage + " saved ink").toEqual(packed(expected));
		expect.soft(packed(loaded), stage + " reopened ink").toEqual(packed(expected));
		expect.soft(s.links.links(id), stage + " live links").toEqual(links);
		expect.soft(file.pdfLinks ?? [], stage + " saved links").toEqual(links);
		expect.soft(reopened.pdfStore.links(id), stage + " reopened links").toEqual(visible);
		return bytes;
	};
	return { v, s, id, pane, peer, live, check, drag: pen(pane.controller) };
}

function eraseCase(name: string, radius: number, run: () => Promise<void>) {
	it(name, async () => {
		const original = getEraserRadiusPx();
		try {
			setEraserRadiusPx(radius);
			expect(getEraserRadiusPx()).toBe(radius);
			await run();
		} finally {
			setEraserRadiusPx(original);
		}
	});
}

for (const radius of [10, 14]) {
	for (const [label, ys] of [
		["near", [202, 201]], ["return", [202, 200]], ["stationary", [200]],
	] as const) {
		eraseCase("linked pieces survive the eraser at radius " + radius + " on " + label, radius, async () => {
			const a = line("a", 80, 100, 160);
			const { s, id, pane, live, check, drag } = await erasePanes([a]);
			const made = await linkStrokes(s, pane, [a]);
			await check("initial", [a], [made]);
			setEraserWholeStrokes(false);
			setTipMode("eraser");
			expect(getEraserRadiusPx()).toBe(radius);
			drag.penDown(at(320, 200), penEv(TIP));
			const pieces = live();
			expect(pieces).toHaveLength(2);
			const ends = [pieces[0]!.points.at(-1)!.x, pieces[1]!.points[0]!.x];
			const reach = radius / SCALE + a.width / 2;
			expect(ends).toEqual([160 - reach, 160 + reach]);
			const grown = { ...made, strokeIds: ["a", ...ids(pieces)] };
			expect(s.links.links(id)).toEqual([grown]);
			for (const y of ys) {
				drag.penRaw([at(320, y)], penEv(TIP));
				expect(live(), "same live pieces after raw " + y).toEqual(pieces);
			}
			drag.penUp(penEv(TIP));
			const cut = await check("lift", pieces, [grown]);
			expect(undo(pane.controller)).toBe(true);
			checkParents(s, id);
			await check("undo", [a], [grown]);
			expect(redo(pane.controller)).toBe(true);
			const redone = await check("redo", pieces, [grown]);
			expect.soft(redone, "redo reproduces the lifted file").toBe(cut);
		});
	}
}

for (const radius of [10, 14]) {
	for (const delta of [1, 0, -1]) {
		const label = delta === 0 ? "touch" : delta > 0 ? "miss" : "cut";
		eraseCase("only a cut adds an undo step at radius " + radius + " on " + label, radius, async () => {
			const a = line("a", 80, 100, 160), b = line("b", 85, 200, 50);
			const { s, id, pane, peer, live, check } = await erasePanes([a, b]);
			const made = await linkStrokes(s, peer, [a]);
			const initial = await check("initial", [a, b], [made]);
			setEraserWholeStrokes(false);
			setTipMode("eraser");
			expect(getEraserRadiusPx()).toBe(radius);
			const y = 200 + radius + SCALE * a.width / 2 + delta;
			contact(pane.controller, [[320, y]]);
			const after = live();
			expect(after).toHaveLength(delta < 0 ? 3 : 2);
			const placed = delta < 0 ? { ...made, strokeIds: ["a", ...ids(after.slice(0, 2))] } : made;
			const cut = await check("lift", delta < 0 ? after : [a, b], [placed]);
			if (delta >= 0) expect.soft(cut, "no cut must leave file alone").toBe(initial);
			checkParents(s, id);
			const changed = undo(pane.controller);
			checkParents(s, id);
			expect.soft(changed, "only a real cut gets an undo action").toBe(delta < 0);
			await check("undo", [a, b], [placed]);
			checkParents(s, id);
			const other = await linkStrokes(s, pane, [b], "Note2.md");
			await check("linked b", [a, b], [placed, other]);
		});
	}
}

async function cutHairpin(below: InkStroke[] = []) {
	const out = line("hairpin", 40, 94, 140);
	const points = [
		...out.points,
		...column("turn", 180, 95, 11).points,
		...line("back", 40, 106, 139).points.reverse(),
	].map((point, i) => ({ ...point, t: i * 8 }));
	const stroke = { ...out, points, bbox: computeBBox(points, 4), color: "#0000cc" };
	const h = await erasePanes([...below, stroke]);
	eraseAt(h.pane, 200, 200, false);
	const pieces = h.live().slice(below.length);
	expect(pieces).toHaveLength(3);
	return { ...h, a: pieces[0]!, b: pieces[1]!, c: pieces[2]! };
}

eraseCase("PDF undo keeps red above blue after a whole erase and reopen", 14, async () => {
	const { pane, live, check, v, id, a, b, c } = await cutHairpin();
	const pen = pane.controller;
	select(pane, [c]);
	expect(pen.selected).toEqual([c.id]);
	expect(pen.recolourInk([c.id], "pen", "#cc0000")).toBe(true);
	contact(pen, [[130, 212], [350, 200]]);
	const before = live();
	expect(ids(before)).toEqual([a.id, b.id, c.id]);
	const crossing = (strokes: readonly InkStroke[]) => strokes
		.filter(st => st.points.some(p => p.x === 180 && p.y === 100)).map(st => st.color);
	expect(crossing(before)).toEqual(["#0000cc", "#cc0000"]);
	const bytes = await check("before erase", before);
	setEraserRadiusPx(28);
	eraseAt(pane, 200, 200, true);
	expect(ids(live())).toEqual([c.id]);
	expect(undo(pen)).toBe(true);
	expect.soft(ids(live())).toEqual(ids(before));
	expect(redo(pen)).toBe(true);
	expect(ids(live())).toEqual([c.id]);
	expect(undo(pen)).toBe(true);
	const saved = await check("second undo", before);
	expect.soft(saved, "same page bytes").toBe(bytes);
	const fresh = session(v);
	await fresh.pdfStore.ensureLoaded(id);
	expect(crossing(fresh.pdfStore.strokes(id))).toEqual(["#0000cc", "#cc0000"]);
});

eraseCase("PDF undo restores both lassoed pieces below their sibling", 14, async () => {
	const { pane, live, check, a, b, c } = await cutHairpin();
	setTipMode("lasso");
	contact(pane.controller, [[60, 170], [380, 170], [380, 230], [200, 230], [200, 200], [60, 200], [60, 170]]);
	expect(pane.controller.selected).toEqual([a.id, b.id]);
	expect(pane.controller.deleteSelection()).toBe(true);
	expect(ids(live())).toEqual([c.id]);
	expect(undo(pane.controller)).toBe(true);
	await check("lasso undo", [a, b, c]);
});

eraseCase("PDF undo follows the lower piece when another pane splits or erases it", 14, async () => {
	for (const whole of [false, true]) {
		const lower = line("lower", 40, 50);
		const { pane, peer, live, check, a, b, c } = await cutHairpin([lower]);
		eraseAt(pane, 360, 200, true);
		expect(ids(live())).toEqual([lower.id, a.id, c.id]);
		eraseAt(peer, 130, 188, whole);
		const pieces = live().slice(1, -1);
		expect(pieces).toHaveLength(whole ? 0 : 2);
		expect(ids(live())).toEqual([lower.id, ...ids(pieces), c.id]);
		expect(undo(pane.controller)).toBe(true);
		await check(whole ? "lower piece gone" : "lower piece split", [lower, ...pieces, b, c]);
	}
});

for (const path of ["undo of a whole erase", "undo of a lasso delete", "redo of a drawing"]) {
	eraseCase("PDF " + path + " stays above a lower line that another pane cut again", 14, async () => {
		const { a, b } = crossingInk();
		const drawn = path === "redo of a drawing";
		const { pane, peer, id, live, check } = await erasePanes(drawn ? [a] : [a, b]);
		eraseAt(peer, 320, 200, false);
		const first = live().filter(st => st.id !== b.id);
		expect(first).toHaveLength(2);
		expect(ids(first)).not.toContain(a.id);
		if (path === "undo of a whole erase") eraseAt(pane, 220, 340, true);
		else if (path === "undo of a lasso delete") {
			select(pane, [b]);
			expect(pane.controller.selected).toEqual([b.id]);
			expect(pane.controller.deleteSelection()).toBe(true);
		} else {
			expect(pane.controller.emit({ type: "add", path: id, strokes: [b] })).toBe(true);
			expect(ids(live())).toEqual([...ids(first), b.id]);
			expect(undo(pane.controller)).toBe(true);
		}
		await check("upper stroke gone", first);
		expect(undo(peer.controller)).toBe(true);
		await check("lower line restored", [a]);
		eraseAt(peer, 320, 200, false);
		const second = live();
		expect(second).toHaveLength(2);
		for (const piece of ids(second)) expect([a.id, ...ids(first)]).not.toContain(piece);
		expect((drawn ? redo : undo)(pane.controller)).toBe(true);
		await check("upper stroke back on top", [...second, b]);
	});
}

for (const path of ["whole erase", "lasso delete"]) {
	eraseCase("PDF undo of a " + path + " stays below a sibling that another pane cut again", 14, async () => {
		const { pane, peer, live, check, a, b, c } = await cutHairpin();
		if (path === "whole erase") {
			select(pane, [c]);
			contact(pane.controller, [[130, 212], [350, 200]]);
			setEraserRadiusPx(28);
			eraseAt(pane, 200, 200, true);
			setEraserRadiusPx(14);
		} else {
			setTipMode("lasso");
			contact(pane.controller, [[60, 170], [380, 170], [380, 230], [200, 230], [200, 200], [60, 200], [60, 170]]);
			expect(pane.controller.selected).toEqual([a.id, b.id]);
			expect(pane.controller.deleteSelection()).toBe(true);
		}
		expect(ids(live())).toEqual([c.id]);
		const [x, y] = path === "whole erase" ? [330, 200] : [130, 212];
		eraseAt(peer, x, y, false);
		const pieces = live();
		expect(pieces).toHaveLength(2);
		expect(ids(pieces)).not.toContain(c.id);
		await check("sibling cut again", pieces);
		expect(undo(pane.controller)).toBe(true);
		await check("both pieces back below", [a, b, ...pieces]);
	});
}

eraseCase("PDF undo of a whole erase stays below a sibling after its cut is undone and redone", 14, async () => {
	const { pane, live, check, a, b, c } = await cutHairpin();
	const pen = pane.controller;
	select(pane, [c]);
	contact(pen, [[130, 212], [350, 200]]);
	const before = live();
	expect(ids(before)).toEqual([a.id, b.id, c.id]);
	setEraserRadiusPx(28);
	eraseAt(pane, 200, 200, true);
	setEraserRadiusPx(14);
	expect(ids(live())).toEqual([c.id]);
	for (let i = 0; i < 3; i++) expect(undo(pen)).toBe(true);
	expect(ids(live())).toEqual(["hairpin"]);
	for (let i = 0; i < 2; i++) expect(redo(pen)).toBe(true);
	expect(ids(live())).toEqual(ids(before));
	expect(redo(pen)).toBe(true);
	expect(ids(live())).toEqual([c.id]);
	expect(undo(pen)).toBe(true);
	await check("both pieces back below", before);
});

function takeUpper(pane: Pane, path: string, b: InkStroke) {
	if (path.startsWith("undo of a whole erase")) eraseAt(pane, 220, 340, true);
	else if (path === "undo of a lasso delete") {
		select(pane, [b]);
		expect(pane.controller.selected).toEqual([b.id]);
		expect(pane.controller.deleteSelection()).toBe(true);
	} else expect(undo(pane.controller)).toBe(true);
}

for (const path of ["undo of a whole erase", "undo of a lasso delete", "redo of a drawing"]) {
	eraseCase("PDF " + path + " stays above a lower line after the other pane redoes an older cut", 14, async () => {
		const { a, b } = crossingInk();
		const drawn = path === "redo of a drawing";
		const { pane, peer, id, live, check } = await erasePanes(drawn ? [a] : [a, b]);
		const lower = () => live().filter(st => st.id !== b.id);
		eraseAt(peer, 320, 200, false);
		const older = lower();
		expect(older).toHaveLength(2);
		expect(undo(peer.controller)).toBe(true);
		expect(ids(lower())).toEqual([a.id]);
		eraseAt(pane, 400, 200, false);
		const mine = lower();
		expect(mine).toHaveLength(2);
		for (const piece of ids(mine)) expect([a.id, ...ids(older)]).not.toContain(piece);
		if (drawn) expect(pane.controller.emit({ type: "add", path: id, strokes: [b] })).toBe(true);
		await check("own cut", [...mine, b]);
		takeUpper(pane, path, b);
		await check("upper stroke gone", mine);
		if (!drawn) {
			expect(undo(pane.controller)).toBe(true);
			await check("upper stroke back", [...mine, b]);
		}
		expect(undo(pane.controller)).toBe(true);
		await check("own cut undone", drawn ? [a] : [a, b]);
		expect(redo(peer.controller)).toBe(true);
		const redone = lower();
		expect(ids(redone)).toEqual(ids(older));
		await check("older cut redone", drawn ? redone : [...redone, b]);
		redo(pane.controller);
		expect(ids(live())).toEqual(ids(drawn ? redone : [...redone, b]));
		expect(redo(pane.controller)).toBe(true);
		if (!drawn) {
			await check("upper stroke gone again", redone);
			expect(undo(pane.controller)).toBe(true);
		}
		await check("upper stroke back on top", [...redone, b]);
	});
}

for (const path of ["undo of a whole erase", "undo of a lasso delete", "redo of a drawing", "undo of a whole erase after a further cut"]) {
	eraseCase("PDF " + path + " stays above the half of a line that another pane brought back", 14, async () => {
		const { a, b } = crossingInk();
		const drawn = path === "redo of a drawing";
		const { pane, peer, id, live, check } = await erasePanes(drawn ? [a] : [a, b]);
		const lower = () => live().filter(st => st.id !== b.id);
		eraseAt(peer, 320, 200, false);
		const [left, right] = lower();
		expect(lower()).toHaveLength(2);
		if (drawn) expect(pane.controller.emit({ type: "add", path: id, strokes: [b] })).toBe(true);
		await check("first cut", [left!, right!, b]);
		eraseAt(peer, 180, 200, true);
		await check("left half gone", [right!, b]);
		takeUpper(pane, path, b);
		await check("upper stroke gone", [right!]);
		expect(undo(peer.controller)).toBe(true);
		await check("left half back", [left!, right!]);
		eraseAt(peer, 420, 200, true);
		await check("right half gone", [left!]);
		let kept = [left!];
		if (path.endsWith("further cut")) {
			eraseAt(peer, 268, 200, false);
			kept = lower();
			expect(kept).toHaveLength(2);
			expect(ids(kept)).not.toContain(left!.id);
		}
		expect((drawn ? redo : undo)(pane.controller)).toBe(true);
		await check("upper stroke back on top", [...kept, b]);
	});
}

eraseCase("PDF undo of a whole erase stays above a lower line that another pane cut again while the eraser was down", 14, async () => {
	const { a, b } = crossingInk();
	const { pane, peer, live, check, drag } = await erasePanes([a, b]);
	eraseAt(peer, 320, 200, false);
	const first = live().slice(0, -1);
	expect(first).toHaveLength(2);
	setTipMode("eraser");
	setEraserWholeStrokes(true);
	drag.penDown(at(220, 340), penEv(TIP));
	expect(ids(live())).toEqual(ids(first));
	expect(undo(peer.controller)).toBe(true);
	expect(ids(live())).toEqual([a.id]);
	eraseAt(peer, 320, 200, false);
	const second = live();
	expect(second).toHaveLength(2);
	for (const piece of ids(second)) expect([a.id, ...ids(first)]).not.toContain(piece);
	drag.penUp(penEv(TIP));
	await check("lift", second);
	expect(undo(pane.controller)).toBe(true);
	await check("upper stroke back on top", [...second, b]);
});

eraseCase("PDF undo of a whole erase stays above a sibling piece that came back while it was away", 14, async () => {
	const { pane, peer, check, a, b, c } = await cutHairpin();
	eraseAt(peer, 130, 188, true);
	await check("first piece gone", [b, c]);
	eraseAt(pane, 120, 212, true);
	await check("last piece gone", [b]);
	expect(undo(peer.controller)).toBe(true);
	await check("first piece back", [a, b]);
	eraseAt(peer, 360, 200, true);
	await check("middle piece gone", [a]);
	expect(undo(pane.controller)).toBe(true);
	await check("last piece back on top", [a, c]);
});

for (const from of ["first", "later"]) {
	eraseCase("PDF undo of a whole erase keeps a cut piece over the red line it crossed after both panes bring ink back out of order, from the " + from + " steps", 14, async () => {
		const z = { ...column("z", 140, 98, 22), color: "#cc0000" };
		const { pane, peer, live, check, a, c } = await cutHairpin([z]);
		eraseAt(pane, 360, 200, false);
		const [b1, b2] = live().slice(2, 4);
		expect(ids(live()), "premise: the turn cut the middle piece in two").toEqual([z.id, a.id, b1!.id, b2!.id, c.id]);
		const crossing = (strokes: readonly InkStroke[]) => strokes
			.filter(st => st.points.some(p => p.x === 140 && p.y === 106)).map(st => st.id);
		expect(crossing(live()), "premise: the lower arm crosses the red line").toEqual([z.id, b2!.id]);
		const premise = (stage: string, strokes: InkStroke[]) => expect(ids(live()), "premise: " + stage).toEqual(ids(strokes));
		if (from === "first") {
			eraseAt(pane, 320, 200, true);
			premise("one sample took both arms", [z, a, c]);
			eraseAt(peer, 120, 212, true);
			premise("last piece gone", [z, a]);
			expect(undo(pane.controller)).toBe(true);
			premise("both arms back", [z, a, b1!, b2!]);
			expect(undo(peer.controller)).toBe(true);
			premise("last piece back under the arms", [z, a, c, b1!, b2!]);
		}
		eraseAt(peer, 280, 236, true);
		eraseAt(pane, 130, 188, true);
		expect(undo(peer.controller)).toBe(true);
		expect(undo(pane.controller)).toBe(true);
		const lower = from === "first" ? [a, z, c, b1!, b2!] : [a, z, b1!, b2!, c];
		premise("first piece back at the bottom", lower);
		eraseAt(pane, 320, 220, true);
		premise("lower arm gone", lower.filter(st => st !== b2));
		eraseAt(peer, 320, 180, true);
		premise("other arm gone", lower.filter(st => st !== b1 && st !== b2));
		expect(undo(pane.controller)).toBe(true);
		await check("lower arm back over the red line", lower.filter(st => st !== b1));
		expect(crossing(live()), "blue on top where the lines cross").toEqual([z.id, b2!.id]);
	});
}

const through = (strokes: readonly InkStroke[], x: number, y: number) => strokes
	.filter(st => st.points.some(p => p.x === x && p.y === y)).map(st => st.id);

async function cutTurn(below: InkStroke[] = []) {
	const h = await cutHairpin(below);
	eraseAt(h.pane, 360, 200, false);
	const [b1, b2] = h.live().slice(below.length + 1, below.length + 3);
	expect(ids(h.live()), "premise: the turn cut the middle piece in two").toEqual([...ids(below), h.a.id, b1!.id, b2!.id, h.c.id]);
	const premise = (stage: string, strokes: InkStroke[]) => expect(ids(h.live()), "premise: " + stage).toEqual(ids(strokes));
	return { ...h, b1: b1!, b2: b2!, premise };
}

async function outOfOrder() {
	const z = { ...column("z", 140, 98, 22), color: "#cc0000" };
	const h = await cutTurn([z]);
	const { pane, peer, premise, a, b1, b2, c } = h;
	eraseAt(pane, 320, 200, true);
	eraseAt(peer, 120, 212, true);
	expect(undo(pane.controller)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	premise("last piece back under the arms", [z, a, c, b1, b2]);
	eraseAt(peer, 280, 236, true);
	eraseAt(pane, 130, 188, true);
	expect(undo(peer.controller)).toBe(true);
	expect(undo(pane.controller)).toBe(true);
	premise("first piece back at the bottom", [a, z, c, b1, b2]);
	return { ...h, z };
}

eraseCase("PDF undo of a whole erase keeps a cut piece over a red line that came back below its lower sibling", 14, async () => {
	const z = { ...column("z", 140, 98, 22), color: "#cc0000" };
	const { pane, peer, live, check, premise, a, b1, b2, c } = await cutTurn([z]);
	expect(through(live(), 140, 106), "premise: the lower arm crosses the red line").toEqual([z.id, b2.id]);
	eraseAt(pane, 320, 220, true);
	premise("lower arm gone", [z, a, b1, c]);
	eraseAt(peer, 320, 180, true);
	eraseAt(peer, 280, 236, true);
	eraseAt(pane, 130, 188, true);
	premise("only the last piece left", [c]);
	expect(undo(peer.controller)).toBe(true);
	expect(undo(pane.controller)).toBe(true);
	premise("first piece back at the bottom", [a, z, c]);
	expect(undo(pane.controller)).toBe(true);
	await check("lower arm back over the red line", [a, z, b2, c]);
	expect(through(live(), 140, 106), "blue on top where the lines cross").toEqual([z.id, b2.id]);
});

eraseCase("PDF undo of a whole erase keeps a cut piece under a red piece drawn over it when the red line's lower piece came back low", 14, async () => {
	const { s, id, pane, peer, live, check, premise, a, b1, b2 } = await cutTurn();
	eraseAt(peer, 120, 212, true);
	const q = { ...column("q", 150, 70, 40), color: "#cc0000" };
	s.pdfStore.commit(id, q);
	eraseAt(peer, 300, 168, false);
	const [q1, q2] = live().slice(3);
	premise("red line cut in two over the arms", [a, b1, b2, q1!, q2!]);
	expect(through(live(), 150, 106), "premise: the upper red piece crosses the lower arm").toEqual([b2.id, q2!.id]);
	eraseAt(pane, 320, 200, true);
	premise("both arms gone", [a, q1!, q2!]);
	eraseAt(peer, 300, 144, true);
	expect(undo(pane.controller)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	premise("lower red piece back under both arms", [a, q1!, b1, b2, q2!]);
	eraseAt(pane, 340, 220, true);
	eraseAt(peer, 340, 180, true);
	eraseAt(peer, 300, 144, true);
	premise("lower arm, other arm and lower red piece gone", [a, q2!]);
	expect(undo(pane.controller)).toBe(true);
	await check("lower arm back under the red line", [a, b2, q2!]);
	expect(through(live(), 150, 106), "red on top where the lines cross").toEqual([b2.id, q2!.id]);
});

eraseCase("PDF undo of a whole erase keeps a cut piece over a sibling that lay under it when it was taken", 14, async () => {
	const { pane, peer, live, check, premise, a, b1, b2, c } = await cutTurn();
	const pen = pane.controller;
	eraseAt(peer, 130, 188, false);
	const [aLow, aHigh] = live().slice(0, 2);
	premise("first piece cut in two", [aLow!, aHigh!, b1, b2, c]);
	select(pane, [c]);
	expect(pen.recolourInk([c.id], "pen", "#cc0000")).toBe(true);
	contact(pen, [[130, 212], [330, 212]]);
	const red = live()[4]!;
	expect(red.id).toBe(c.id);
	expect(through(live(), 150, 106), "premise: the red piece lies over the lower arm").toEqual([b2.id, red.id]);
	setEraserRadiusPx(28);
	eraseAt(pane, 200, 200, true);
	setEraserRadiusPx(14);
	premise("one sample took three pieces", [aLow!, red]);
	eraseAt(peer, 380, 212, true);
	expect(undo(pane.controller)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	premise("red piece back under the three", [aLow!, red, aHigh!, b1, b2]);
	eraseAt(pane, 230, 212, true);
	setEraserRadiusPx(28);
	eraseAt(peer, 200, 200, true);
	setEraserRadiusPx(14);
	premise("lower arm, then the other two gone", [aLow!, red]);
	expect(undo(pane.controller)).toBe(true);
	await check("lower arm back over the red piece", [aLow!, red, b2]);
	expect(through(live(), 150, 106), "blue on top, as just before it was taken").toEqual([red.id, b2.id]);
});

eraseCase("PDF undo of a whole erase keeps a cut piece over a red line that was away when it was taken", 14, async () => {
	const z = { ...column("z", 140, 98, 22), color: "#cc0000" };
	const { pane, peer, live, check, premise, a, b1, b2, c } = await cutTurn([z]);
	eraseAt(peer, 280, 236, true);
	eraseAt(pane, 130, 188, true);
	expect(undo(peer.controller)).toBe(true);
	expect(undo(pane.controller)).toBe(true);
	premise("first piece back at the bottom", [a, z, b1, b2, c]);
	eraseAt(peer, 280, 236, true);
	eraseAt(pane, 320, 220, true);
	premise("red line and lower arm gone", [a, b1, c]);
	expect(undo(peer.controller)).toBe(true);
	premise("red line back over the first piece", [a, z, b1, c]);
	eraseAt(peer, 320, 180, true);
	expect(undo(pane.controller)).toBe(true);
	await check("lower arm back over the red line", [a, z, b2, c]);
	expect(through(live(), 140, 106), "blue on top where the lines cross").toEqual([z.id, b2.id]);
});

for (const first of ["red line", "last piece"]) {
	eraseCase("PDF undo of a whole erase keeps a cut piece over the red line after the other pane took it and the last piece, " + first + " first", 14, async () => {
		const { pane, peer, live, check, premise, z, a, b1, b2, c } = await outOfOrder();
		const order = first === "red line" ? [[280, 236], [120, 212]] : [[120, 212], [280, 236]];
		for (const [x, y] of order) eraseAt(peer, x!, y!, true);
		premise("red line and last piece gone", [a, b1, b2]);
		eraseAt(pane, 320, 220, true);
		expect(undo(peer.controller)).toBe(true);
		expect(undo(peer.controller)).toBe(true);
		premise("red line and last piece back", [a, z, c, b1]);
		eraseAt(peer, 320, 180, true);
		expect(undo(pane.controller)).toBe(true);
		await check("lower arm back over the red line", [a, z, c, b2]);
		expect(through(live(), 140, 106), "blue on top where the lines cross").toEqual([z.id, b2.id]);
	});
}

eraseCase("PDF undo of a whole erase keeps a cut piece over a sibling that was away when it was taken", 14, async () => {
	const { pane, peer, live, check, premise, z, a, b1, b2, c } = await outOfOrder();
	eraseAt(peer, 120, 212, true);
	eraseAt(pane, 320, 220, true);
	premise("last piece and lower arm gone", [a, z, b1]);
	expect(undo(peer.controller)).toBe(true);
	premise("last piece back over the red line", [a, z, c, b1]);
	eraseAt(peer, 320, 180, true);
	expect(undo(pane.controller)).toBe(true);
	await check("lower arm back over the last piece", [a, z, c, b2]);
	expect(through(live(), 140, 106), "blue on top where the lines cross").toEqual([z.id, b2.id]);
});

for (const last of ["lower arm", "other arm"]) {
	eraseCase("PDF undo of a lasso delete keeps a cut piece over a red line that was away when a redo took it again, " + last + " back last", 14, async () => {
		const z = { ...column("z", 140, 98, 60), color: "#cc0000" };
		const { pane, peer, live, check, premise, a, b1, b2, c } = await cutTurn([z]);
		eraseAt(peer, 280, 236, true);
		eraseAt(pane, 130, 188, true);
		expect(undo(peer.controller)).toBe(true);
		expect(undo(pane.controller)).toBe(true);
		premise("first piece back at the bottom", [a, z, b1, b2, c]);
		select(pane, [b2]);
		expect(pane.controller.selected).toEqual([b2.id]);
		expect(pane.controller.deleteSelection()).toBe(true);
		eraseAt(peer, 320, 180, true);
		eraseAt(peer, 280, 236, true);
		premise("both arms and the red line gone", [a, c]);
		expect(undo(pane.controller)).toBe(true);
		premise("lower arm back", [a, b2, c]);
		expect(redo(pane.controller)).toBe(true);
		premise("lower arm gone again", [a, c]);
		expect(undo(peer.controller)).toBe(true);
		premise("red line back", [a, z, c]);
		if (last === "lower arm") expect(undo(peer.controller)).toBe(true);
		expect(undo(pane.controller)).toBe(true);
		if (last === "other arm") expect(undo(peer.controller)).toBe(true);
		await check("lower arm back over the red line", [a, z, b1, b2, c]);
		expect(through(live(), 140, 106), "blue on top where the lines cross").toEqual([z.id, b2.id]);
	});
}

eraseCase("PDF undo of a lasso delete keeps a cut piece under its last piece that was away when a redo took it again", 14, async () => {
	const z = { ...column("z", 140, 98, 60), color: "#cc0000" };
	const { pane, peer, live, check, premise, a, b1, b2, c } = await cutTurn([z]);
	eraseAt(peer, 280, 236, true);
	eraseAt(pane, 130, 188, true);
	expect(undo(peer.controller)).toBe(true);
	expect(undo(pane.controller)).toBe(true);
	premise("first piece back at the bottom", [a, z, b1, b2, c]);
	select(pane, [b2]);
	expect(pane.controller.selected).toEqual([b2.id]);
	expect(pane.controller.deleteSelection()).toBe(true);
	eraseAt(peer, 320, 180, true);
	premise("both arms gone", [a, z, c]);
	expect(undo(pane.controller)).toBe(true);
	premise("lower arm back", [a, z, b2, c]);
	eraseAt(peer, 120, 212, true);
	expect(redo(pane.controller)).toBe(true);
	premise("last piece and lower arm gone", [a, z]);
	expect(undo(peer.controller)).toBe(true);
	premise("last piece back", [a, z, c]);
	expect(undo(pane.controller)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	await check("lower arm back under the last piece", [a, z, b1, b2, c]);
	expect(through(live(), 140, 106), "blue on top where the lines cross").toEqual([z.id, b2.id]);
});

for (const path of ["whole erase", "lasso delete"]) {
	eraseCase("PDF undo of a " + path + " of every piece of a line puts them back in drawing order", 14, async () => {
		const { pane, live, check, a, b, c } = await cutHairpin();
		if (path === "whole erase") {
			setEraserRadiusPx(28);
			eraseAt(pane, 200, 200, true);
			setEraserRadiusPx(14);
		} else {
			select(pane, [a, b, c]);
			expect(pane.controller.selected).toEqual(ids([a, b, c]));
			expect(pane.controller.deleteSelection()).toBe(true);
		}
		expect(ids(live()), "premise: all three pieces gone").toEqual([]);
		expect(undo(pane.controller)).toBe(true);
		await check("all three back", [a, b, c]);
	});
}

import { eraseSlots, rememberDepth, type EraseSlot } from "./PdfInkHistory";
import type { InkOp } from "../inline/InkHistory";

const premiseList = (live: () => InkStroke[], stage: string, strokes: InkStroke[]) =>
	expect(ids(live()), "premise: " + stage).toEqual(ids(strokes));

eraseCase("PDF undo of a lasso delete keeps a stroke over the line it was drawn over after a redo took it while another line was away", 14, async () => {
	const { a, b } = crossingInk();
	const q = line("q", 185, 300, 35);
	const { pane, peer, live, check } = await erasePanes([a, q, b]);
	select(pane, [b]);
	expect(pane.controller.selected).toEqual([b.id]);
	expect(pane.controller.deleteSelection()).toBe(true);
	eraseAt(pane, 320, 200, true);
	eraseAt(peer, 400, 600, true);
	premiseList(live, "all three gone", []);
	expect(undo(pane.controller)).toBe(true);
	expect(undo(pane.controller)).toBe(true);
	premiseList(live, "blue back over red", [a, b]);
	expect(redo(pane.controller)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	premiseList(live, "q back at the bottom", [q, a]);
	expect(undo(pane.controller)).toBe(true);
	await check("blue back over red", [q, a, b]);
	expect(through(live(), 110, 100), "blue on top where the lines cross").toEqual([a.id, b.id]);
});

eraseCase("PDF redo of a drawing keeps it over the line it was drawn over after its undo ran again while another line was away", 14, async () => {
	const a = { ...line("a", 80, 100, 160), color: "#cc0000" };
	const q = line("q", 185, 300, 35);
	const { pane, peer, live, check } = await erasePanes([a, q]);
	setTipMode("nib");
	contact(pane.controller, Array.from({ length: 31 }, (_, i) => [220, 100 + i * 10] as const));
	const drawn = live();
	expect(drawn, "premise: the drawing is on the page").toHaveLength(3);
	const b = drawn[2]!;
	expect(undo(pane.controller)).toBe(true);
	premiseList(live, "drawing undone", [a, q]);
	expect(redo(pane.controller)).toBe(true);
	premiseList(live, "drawing back", [a, q, b]);
	eraseAt(pane, 320, 200, true);
	eraseAt(peer, 400, 600, true);
	premiseList(live, "a and q gone", [b]);
	expect(undo(pane.controller)).toBe(true);
	premiseList(live, "a back under the drawing", [a, b]);
	expect(undo(pane.controller)).toBe(true);
	premiseList(live, "drawing undone again", [a]);
	expect(undo(peer.controller)).toBe(true);
	premiseList(live, "q back at the bottom", [q, a]);
	expect(redo(pane.controller)).toBe(true);
	await check("drawing back over red", [q, a, b]);
});

eraseCase("PDF undo of a lasso delete keeps a cut piece under its later sibling that was away at both takes", 14, async () => {
	const { pane, peer, live, check, a, b1, b2, c } = await cutTurn();
	const pen = pane.controller;
	select(pane, [c]);
	expect(pen.recolourInk([c.id], "pen", "#cc0000")).toBe(true);
	contact(pen, [[130, 212], [330, 212]]);
	const red = live()[3]!;
	expect(red.id).toBe(c.id);
	expect(through(live(), 150, 106), "premise: the red piece lies over the lower arm").toEqual([b2.id, red.id]);
	eraseAt(peer, 380, 212, true);
	premiseList(live, "red piece gone", [a, b1, b2]);
	select(pane, [b2]);
	expect(pen.selected).toEqual([b2.id]);
	expect(pen.deleteSelection()).toBe(true);
	expect(undo(pen)).toBe(true);
	premiseList(live, "lower arm back", [a, b1, b2]);
	eraseAt(peer, 320, 180, true);
	expect(redo(pen)).toBe(true);
	premiseList(live, "both arms gone", [a]);
	expect(undo(peer.controller)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	premiseList(live, "other arm and red piece back", [a, b1, red]);
	eraseAt(peer, 320, 180, true);
	expect(undo(pen)).toBe(true);
	await check("lower arm back under the red piece", [a, b2, red]);
	expect(through(live(), 150, 106), "red on top where the lines cross").toEqual([b2.id, red.id]);
});

eraseCase("PDF undo of a lasso delete keeps a cut piece under a red piece after a redo took it while the red line's lower piece was away", 14, async () => {
	const { s, id, pane, peer, live, check, a, b1, b2 } = await cutTurn();
	eraseAt(peer, 120, 212, true);
	const q = { ...column("q", 150, 70, 40), color: "#cc0000" };
	s.pdfStore.commit(id, q);
	eraseAt(peer, 300, 168, false);
	const [q1, q2] = live().slice(3);
	premiseList(live, "red line cut in two over the arms", [a, b1, b2, q1!, q2!]);
	eraseAt(pane, 320, 200, true);
	eraseAt(peer, 300, 144, true);
	expect(undo(pane.controller)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	premiseList(live, "lower red piece back under both arms", [a, q1!, b1, b2, q2!]);
	setTipMode("lasso");
	contact(pane.controller, box(200, 182, 360, 194));
	expect(pane.controller.selected).toEqual([b1.id]);
	expect(pane.controller.deleteSelection()).toBe(true);
	expect(undo(pane.controller)).toBe(true);
	premiseList(live, "upper arm back", [a, q1!, b1, b2, q2!]);
	eraseAt(peer, 300, 144, true);
	expect(redo(pane.controller)).toBe(true);
	premiseList(live, "upper arm and lower red piece gone", [a, b2, q2!]);
	expect(undo(pane.controller)).toBe(true);
	await check("upper arm back under the red piece", [a, b1, b2, q2!]);
	expect(through(live(), 150, 94), "red on top where the lines cross").toEqual([b1.id, q2!.id]);
});

eraseCase("PDF undo of a lasso delete keeps a stroke under a red piece after a redo took it while the red line's lower piece was away", 14, async () => {
	const t = { ...line("t", 80, 100, 160), color: "#0000cc" };
	const q = { ...column("q", 150, 50, 100), color: "#cc0000" };
	const { pane, peer, live, check } = await erasePanes([t, q]);
	eraseAt(peer, 300, 140, false);
	const [q1, q2] = live().slice(1);
	premiseList(live, "red line cut in two", [t, q1!, q2!]);
	eraseAt(peer, 200, 200, true);
	eraseAt(pane, 300, 110, true);
	premiseList(live, "only the upper red piece left", [q2!]);
	expect(undo(peer.controller)).toBe(true);
	expect(undo(pane.controller)).toBe(true);
	premiseList(live, "lower red piece back at the bottom", [q1!, t, q2!]);
	select(pane, [t]);
	expect(pane.controller.selected).toEqual([t.id]);
	expect(pane.controller.deleteSelection()).toBe(true);
	expect(undo(pane.controller)).toBe(true);
	premiseList(live, "blue back", [q1!, t, q2!]);
	eraseAt(peer, 300, 110, true);
	expect(redo(pane.controller)).toBe(true);
	premiseList(live, "blue and lower red piece gone", [q2!]);
	expect(undo(pane.controller)).toBe(true);
	await check("blue back under the red piece", [t, q2!]);
	expect(through(live(), 150, 100), "red on top where the lines cross").toEqual([t.id, q2!.id]);
});

eraseCase("PDF undo of a whole erase keeps a cut piece over a sibling that lay under it when a redo took it", 14, async () => {
	const { pane, peer, live, check, a, b, c } = await cutHairpin();
	const pen = pane.controller;
	select(pane, [c]);
	expect(pen.recolourInk([c.id], "pen", "#cc0000")).toBe(true);
	contact(pen, [[130, 212], [350, 200]]);
	const red = live()[2]!;
	expect(red.id).toBe(c.id);
	expect(through(live(), 180, 100), "premise: the red piece lies over the middle piece").toEqual([b.id, red.id]);
	eraseAt(pane, 240, 188, true);
	premiseList(live, "middle piece gone", [a, red]);
	eraseAt(peer, 120, 188, true);
	eraseAt(peer, 400, 200, true);
	premiseList(live, "all gone", []);
	expect(undo(pen)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	premiseList(live, "back out of order", [a, red, b]);
	expect(redo(pen)).toBe(true);
	eraseAt(peer, 120, 188, true);
	premiseList(live, "only the red piece left", [red]);
	expect(undo(pen)).toBe(true);
	await check("middle piece back over the red piece", [red, b]);
	expect(through(live(), 180, 100), "blue on top, as the redo found it").toEqual([red.id, b.id]);
});

eraseCase("PDF undo of a lasso delete keeps a cut piece over its other arm that came back while a red line under both was away", 14, async () => {
	const z = { ...column("z", 140, 98, 60), color: "#cc0000" };
	const { pane, peer, live, check, premise, a, b1, b2, c } = await cutTurn([z]);
	eraseAt(peer, 280, 236, true);
	eraseAt(pane, 130, 188, true);
	expect(undo(peer.controller)).toBe(true);
	expect(undo(pane.controller)).toBe(true);
	premise("first piece back at the bottom", [a, z, b1, b2, c]);
	eraseAt(peer, 280, 236, true);
	select(pane, [b2]);
	expect(pane.controller.selected).toEqual([b2.id]);
	expect(pane.controller.deleteSelection()).toBe(true);
	eraseAt(peer, 320, 180, true);
	premise("red line and both arms gone", [a, c]);
	expect(undo(pane.controller)).toBe(true);
	expect(redo(pane.controller)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	premise("other arm back, then the red line under it", [a, z, b1, c]);
	expect(undo(pane.controller)).toBe(true);
	await check("lower arm back over the other arm", [a, z, b1, b2, c]);
	expect(through(live(), 140, 106), "blue on top where the lines cross").toEqual([z.id, b2.id]);
});

eraseCase("PDF undo of a lasso delete keeps a cut piece under a red line that lay over it when it was first taken and came back under its other arm", 14, async () => {
	const { s, id, pane, peer, live, check, premise, a, b1, b2 } = await cutTurn();
	const third = await openPane(s);
	expect(idOf(s, third)).toBe(id);
	eraseAt(peer, 120, 212, true);
	const q = { ...column("q", 150, 100, 40), color: "#cc0000" };
	s.pdfStore.commit(id, q);
	premise("red line over the lower arm", [a, b1, b2, q]);
	expect(through(live(), 150, 106), "premise: the red line crosses the lower arm").toEqual([b2.id, q.id]);
	select(pane, [b2]);
	expect(pane.controller.selected).toEqual([b2.id]);
	expect(pane.controller.deleteSelection()).toBe(true);
	eraseAt(peer, 320, 180, true);
	eraseAt(third, 300, 260, true);
	premise("both arms and the red line gone", [a]);
	expect(undo(pane.controller)).toBe(true);
	expect(redo(pane.controller)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	expect(undo(third.controller)).toBe(true);
	premise("other arm back, then the red line under it", [a, q, b1]);
	expect(undo(pane.controller)).toBe(true);
	await check("lower arm back under the red line", [a, b2, q, b1]);
	expect(through(live(), 150, 106), "red on top where the lines cross").toEqual([b2.id, q.id]);
});

eraseCase("PDF undo of a whole erase keeps a stroke over a line that was away when a redo took it", 14, async () => {
	const { a, b } = crossingInk();
	const z = { ...line("z", 80, 150, 160), color: "#cc0000" };
	const { pane, peer, live, check } = await erasePanes([a, z, b]);
	eraseAt(pane, 220, 340, true);
	premiseList(live, "blue gone", [a, z]);
	eraseAt(peer, 320, 300, true);
	premiseList(live, "lower red line gone", [a]);
	expect(undo(pane.controller)).toBe(true);
	expect(redo(pane.controller)).toBe(true);
	premiseList(live, "blue gone again", [a]);
	expect(undo(peer.controller)).toBe(true);
	premiseList(live, "lower red line back", [a, z]);
	expect(undo(pane.controller)).toBe(true);
	await check("blue back over both red lines", [a, z, b]);
	expect(through(live(), 110, 150), "blue on top where the lines cross").toEqual([z.id, b.id]);
});

it("PDF redo of a lasso delete keeps one list per page for ink that is away", () => {
	const [z, a, b, c] = ["z", "a", "b", "c"].map((id, i) => line(id, 40, 50 + i * 20));
	const strokes = [b!, c!], doc = {};
	const op: InkOp = { type: "remove", path: "doc", strokes, indices: [2, 3] };
	rememberDepth(doc, [z!, a!, b!, c!], op);
	expect(eraseSlots.get(strokes)!.kept, "nothing is kept at the first take").toBeUndefined();
	rememberDepth(doc, [a!, b!, c!], op);
	const take = eraseSlots.get(strokes)!;
	const run = (slot: EraseSlot) => {
		const out: string[] = [];
		for (let next = slot; next; next = next.below) out.push(next.away ? next.id + " away" : next.id);
		return out;
	};
	expect(run(take.kept!.get("c"))).toEqual(["b", "a", "z away"]);
	expect(run(take.kept!.get("b"))).toEqual(["a", "z away"]);
	expect(take.kept!.get("c")!.below, "the upper stroke's run goes on into the lower stroke's").toBe(take.kept!.get("b"));
	expect(run(take.slots.get("c"))).toEqual(["b", "a"]);
	expect(run(take.slots.get("b"))).toEqual(["a"]);
	rememberDepth(doc, [z!, a!, b!, c!], op);
	expect(eraseSlots.get(strokes)!.kept, "nothing is kept once the ink is back").toBeUndefined();
});

eraseCase("PDF undo of a lasso delete keeps a cut piece under its later sibling that came back under its other arm", 14, async () => {
	const { pane, peer, live, check, premise, a, b1, b2, c } = await cutTurn();
	const pen = pane.controller;
	select(pane, [c]);
	expect(pen.recolourInk([c.id], "pen", "#cc0000")).toBe(true);
	contact(pen, [[130, 212], [390, 212]]);
	const red = live()[3]!;
	expect(red.id).toBe(c.id);
	expect(through(live(), 172, 106), "premise: the red piece lies over the lower arm").toEqual([b2.id, red.id]);
	select(pane, [b1, b2]);
	expect(pen.selected).toEqual([b1.id, b2.id]);
	expect(pen.deleteSelection()).toBe(true);
	premise("both arms gone", [a, red]);
	eraseAt(peer, 420, 212, true);
	premise("red piece gone", [a]);
	expect(undo(pen)).toBe(true);
	premise("both arms back", [a, b1, b2]);
	select(pane, [b2]);
	expect(pen.selected).toEqual([b2.id]);
	expect(pen.deleteSelection()).toBe(true);
	expect(undo(pen)).toBe(true);
	premise("lower arm back", [a, b1, b2]);
	eraseAt(peer, 320, 180, true);
	premise("other arm gone", [a, b2]);
	expect(redo(pen)).toBe(true);
	premise("both arms gone again", [a]);
	expect(undo(peer.controller)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	premise("other arm back, then the red piece under it", [a, red, b1]);
	expect(undo(pen)).toBe(true);
	await check("lower arm back under the red piece", [a, b2, red, b1]);
	expect(through(live(), 172, 106), "red on top where the lines cross").toEqual([b2.id, red.id]);
});

eraseCase("PDF undo of a lasso delete keeps a cut piece under a red line drawn over it that no take saw and that came back under its other arm", 14, async () => {
	const { s, id, pane, peer, live, check, premise, a, b1, b2 } = await cutTurn();
	const pen = pane.controller;
	eraseAt(peer, 120, 212, true);
	const q = { ...column("q", 150, 100, 40), color: "#cc0000" };
	s.pdfStore.commit(id, q);
	premise("red line over the lower arm", [a, b1, b2, q]);
	expect(through(live(), 150, 106), "premise: the red line crosses the lower arm").toEqual([b2.id, q.id]);
	select(pane, [b1, b2]);
	expect(pen.selected).toEqual([b1.id, b2.id]);
	expect(pen.deleteSelection()).toBe(true);
	premise("both arms gone", [a, q]);
	eraseAt(peer, 300, 260, true);
	premise("red line gone", [a]);
	expect(undo(pen)).toBe(true);
	premise("both arms back", [a, b1, b2]);
	select(pane, [b2]);
	expect(pen.selected).toEqual([b2.id]);
	expect(pen.deleteSelection()).toBe(true);
	expect(undo(pen)).toBe(true);
	premise("lower arm back", [a, b1, b2]);
	eraseAt(peer, 320, 180, true);
	premise("other arm gone", [a, b2]);
	expect(redo(pen)).toBe(true);
	premise("both arms gone again", [a]);
	expect(undo(peer.controller)).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	premise("other arm back, then the red line under it", [a, q, b1]);
	expect(undo(pen)).toBe(true);
	await check("lower arm back under the red line", [a, b2, q, b1]);
	expect(through(live(), 150, 106), "red on top where the lines cross").toEqual([b2.id, q.id]);
});

for (const later of ["and a red line drawn over it", "alone"]) {
	eraseCase("PDF undo of a lasso delete keeps a cut piece under its upper piece after a line under it came back on top, the upper piece taken " + later, 14, async () => {
		const a = line("a", 80, 300, 30);
		const q = { ...column("q", 100, 80, 40), color: "#cc0000" };
		const whole = { ...line("whole", 80, 100, 160), color: "#0000cc" };
		const { s, id, pane, peer, live, check } = await erasePanes([a, q, whole]);
		const pen = pane.controller;
		eraseAt(peer, 320, 200, false);
		const [b1, b2] = live().slice(2);
		premiseList(live, "blue line cut in two", [a, q, b1!, b2!]);
		const r = { ...column("r", 120, 60, 45), color: "#cc0000" };
		const top = later === "alone" ? [] : [r];
		if (top.length) s.pdfStore.commit(id, r);
		expect(through(live(), 100, 100), "premise: the lower piece crosses the first red line").toEqual([q.id, b1!.id]);
		expect(through(live(), 120, 100), "premise: the later red line crosses the lower piece").toEqual([b1!.id, ...ids(top)]);
		eraseAt(pane, 200, 230, true);
		premiseList(live, "first red line gone", [a, b1!, b2!, ...top]);
		setTipMode("eraser");
		setEraserWholeStrokes(true);
		contact(peer.controller, top.length ? [[400, 200], [240, 130]] : [[400, 200]]);
		premiseList(live, "upper piece gone, and the later red line with it", [a, b1!]);
		expect(undo(pen)).toBe(true);
		premiseList(live, "first red line back", [a, q, b1!]);
		select(pane, [b1!]);
		expect(pen.selected).toEqual([b1!.id]);
		expect(pen.deleteSelection()).toBe(true);
		expect(undo(pen)).toBe(true);
		premiseList(live, "lower piece back", [a, q, b1!]);
		eraseAt(peer, 200, 230, true);
		premiseList(live, "first red line gone again", [a, b1!]);
		expect(redo(pen)).toBe(true);
		premiseList(live, "lower piece gone again", [a]);
		expect(undo(peer.controller)).toBe(true);
		premiseList(live, "first red line back", [a, q]);
		expect(undo(peer.controller)).toBe(true);
		premiseList(live, "upper piece back under the first red line, and the later red line with it", [a, b2!, ...top, q]);
		expect(undo(pen)).toBe(true);
		await check("lower piece back under its upper piece", [a, b1!, b2!, ...top, q]);
		if (top.length) expect(through(live(), 120, 100), "red on top where the lines cross").toEqual([b1!.id, r.id]);
	});
}

eraseCase("PDF undo of a lasso delete as the very next step gives back the page it took from after earlier returns left it out of drawing order", 14, async () => {
	const z = { ...column("Z", 150, 70, 105), color: "#cc0000" };
	const { pane, peer, live, check, premise, a, b1, b2, c } = await cutTurn([z]);
	const pen = peer.controller;
	const lasso = (from: Pane, stroke: InkStroke) => {
		select(from, [stroke]);
		expect(from.controller.selected).toEqual([stroke.id]);
		expect(from.controller.deleteSelection()).toBe(true);
	};
	lasso(peer, b2);
	lasso(peer, c);
	lasso(peer, a);
	premise("red line and upper arm left", [z, b1]);
	eraseAt(peer, 300, 320, true);
	premise("red line gone", [b1]);
	lasso(pane, b1);
	premise("page empty", []);
	expect(undo(pen)).toBe(true);
	premise("red line back", [z]);
	expect(undo(pane.controller)).toBe(true);
	premise("upper arm back at the bottom", [b1, z]);
	expect(undo(pen)).toBe(true);
	premise("first piece back", [b1, z, a]);
	expect(undo(pen)).toBe(true);
	premise("last piece back", [b1, z, a, c]);
	expect(undo(pen)).toBe(true);
	premise("lower arm back under the last piece", [b1, z, a, b2, c]);
	expect(through(live(), 150, 106), "premise: the lower arm lies over the red line").toEqual([z.id, b2.id]);
	lasso(peer, z);
	premise("red line gone again", [b1, a, b2, c]);
	expect(undo(pen)).toBe(true);
	await check("red line back where the lasso found it", [b1, z, a, b2, c]);
	expect(through(live(), 150, 106), "blue on top where the lines cross").toEqual([z.id, b2.id]);
});

function pointAlone(stroke: InkStroke, all: readonly InkStroke[]) {
	const reach = getEraserRadiusPx() / SCALE + 2;
	return stroke.points.find(p => all.every(other => other.id === stroke.id
		|| other.points.every(q => Math.hypot(p.x - q.x, p.y - q.y) > reach + other.width / 2)));
}

function takeAndPutBackEach(panes: readonly Pane[], live: () => InkStroke[], label: string) {
	const made = { lasso: 0, whole: 0 };
	let turn = 0;
	for (const stroke of live()) {
		for (const how of ["lasso", "whole"] as const) {
			const before = ids(live());
			const pane = panes[turn++ % panes.length]!;
			if (how === "lasso") {
				setTipMode("lasso");
				contact(pane.controller, around(stroke));
				if (pane.controller.selected.join() !== stroke.id) {
					(pane.controller as unknown as { clearSelection(): void }).clearSelection();
					continue;
				}
				expect(pane.controller.deleteSelection()).toBe(true);
			} else {
				const spot = pointAlone(stroke, live());
				if (!spot) continue;
				eraseAt(pane, spot.x * SCALE, spot.y * SCALE, true);
			}
			const where = label + ", " + how + " take of stroke " + before.indexOf(stroke.id) + " of " + before.length;
			expect(ids(live()), where + ": one stroke gone").toEqual(before.filter(id => id !== stroke.id));
			expect(undo(pane.controller)).toBe(true);
			expect(ids(live()), where + ": the page after its undo").toEqual(before);
			made[how]++;
		}
	}
	return made;
}

function mixes(x: string, y: string): string[] {
	if (!x || !y) return [x + y];
	return [...mixes(x.slice(1), y).map(rest => x[0] + rest), ...mixes(x, y.slice(1)).map(rest => y[0] + rest)];
}

async function mixedCrossing(returns: number, steps: string, mode: string, mix: string, three: boolean) {
	const { a } = crossingInk();
	const bx = ["RULUD", "LRUU", "SUD"].includes(steps) ? 210 : 110;
	const b = { ...column("b", bx, 50, 150), color: "#0000cc" };
	const k = line("k", 80, 260, 40), z = line("z", 160, 260, 40);
	const below = returns === 0 ? [a] : returns === 1 ? [a, z] : [k, a, z];
	const h = await erasePanes(mode === "draw" ? below : [...below, b]);
	const { pane, peer, id, live } = h, pen = pane.controller, other = peer.controller;
	if (returns > 0) {
		eraseAt(peer, 180, 200, true);
		eraseAt(pane, 355, 520, true);
		expect(undo(other)).toBe(true);
		expect(undo(pen)).toBe(true);
		expect(ids(live()).slice(-2 - (mode === "draw" ? 0 : 1)), "premise: the two lines came back").toEqual(["z", "a", ...(mode === "draw" ? [] : ["b"])]);
	}
	if (steps !== "EUDU") eraseAt(peer, 320, 200, false);
	if (mode === "draw") expect(pen.emit({ type: "add", path: id, strokes: [b] })).toBe(true);
	expect(ids(live()).at(-1), "premise: the blue line is on top").toBe("b");
	for (const op of mix) {
		if (op === "p") {
			if (mode === "draw") expect(undo(pen)).toBe(true);
			else if (mode === "whole") eraseAt(pane, bx * 2, 340, true);
			else {
				select(pane, [b]);
				expect(pen.selected).toEqual(["b"]);
				expect(pen.deleteSelection()).toBe(true);
			}
			expect(ids(live()), "premise: the blue line went").not.toContain("b");
		} else if (op === "q" || op === "s") expect((mode === "draw" ? redo : undo)(pen)).toBe(true);
		else if (op === "r") expect((mode === "draw" ? undo : redo)(pen)).toBe(true);
		else if (op === "L" || op === "E") eraseAt(peer, 180, 200, true);
		else if (op === "R") eraseAt(peer, 370, 200, true);
		else if (op === "K") eraseAt(peer, 320, 200, false);
		else if (op === "S") eraseAt(peer, 380, 200, false);
		else expect((op === "U" ? undo : redo)(other)).toBe(true);
	}
	const panes = three ? [pane, peer, await openPane(h.s)] : [pane, peer];
	return takeAndPutBackEach(panes, live, [returns, steps, mode, mix, panes.length].join(" "));
}

async function mixedHairpin(late: boolean, low: boolean, early: boolean, mode: string, mix: string, three: boolean) {
	const z = { ...column("Z", 150, 70, 105), color: "#cc0000" };
	const h = await cutHairpin([z]);
	const { pane, peer, live, a, c } = h, pen = pane.controller, other = peer.controller;
	const spots: Record<string, readonly [number, number]> = { A: [120, 188], C: [120, 212], L: [245, 188], Z: [300, 320] };
	const hit = (target: Pane, key: string) => eraseAt(target, spots[key]![0], spots[key]![1], true);
	let arms: InkStroke[] = [];
	const split = () => {
		const whole = new Set(ids(live()));
		eraseAt(pane, 360, 200, false);
		arms = live().filter(st => !whole.has(st.id));
		expect(arms, "premise: the middle piece is cut in two").toHaveLength(2);
	};
	if (early) split();
	if (late) {
		eraseAt(pane, 245, 200, true);
		hit(peer, "C");
		expect(undo(pen)).toBe(true);
		expect(undo(other)).toBe(true);
	}
	if (low) {
		hit(peer, "Z");
		hit(pane, "A");
		expect(undo(other)).toBe(true);
		expect(undo(pen)).toBe(true);
	}
	if (!early) split();
	expect(ids(live()), "premise: the page the steps start from")
		.toEqual(ids([...(low ? [a, z] : [z, a]), ...(late ? [c, ...arms] : [...arms, c])]));
	for (const op of mix) {
		if (op === "p") {
			if (mode === "whole") eraseAt(pane, 245, 212, true);
			else {
				select(pane, [arms[1]!]);
				expect(pen.selected).toEqual([arms[1]!.id]);
				expect(pen.deleteSelection()).toBe(true);
			}
			expect(ids(live()), "premise: the lower arm went").not.toContain(arms[1]!.id);
		} else if (op === "q" || op === "s") expect(undo(pen)).toBe(true);
		else if (op === "r") expect(redo(pen)).toBe(true);
		else if (op === "U") expect(undo(other)).toBe(true);
		else if (op === "D") expect(redo(other)).toBe(true);
		else hit(peer, op);
	}
	const panes = three ? [pane, peer, await openPane(h.s)] : [pane, peer];
	return takeAndPutBackEach(panes, live, [late, low, early, mode, mix, panes.length].join(" "));
}

type TakeBackRun = (three: boolean) => Promise<{ lasso: number; whole: number }>;
const takeBackRuns: TakeBackRun[] = [];
for (const returns of [0, 1, 2]) {
	for (const steps of ["LURUD", "RULUD", "LRUU", "UKUD", "UDUD", "SUD", "EUDU"]) {
		for (const mode of ["whole", "lasso", "draw"]) {
			for (const mix of mixes("pqrs", steps)) takeBackRuns.push(three => mixedCrossing(returns, steps, mode, mix, three));
		}
	}
}
for (const [late, low] of [[false, true], [true, false], [true, true]] as const) {
	for (const mode of ["whole", "lasso"]) {
		for (const steps of ["L", "LU", "LUD", "ZUL", "CUL", "AUL", "ZLUU", "LZUU", "CLUU", "LCUU"]) {
			for (const mix of mixes("pqrs", steps)) takeBackRuns.push(three => mixedHairpin(late, low, false, mode, mix, three));
		}
	}
}
for (const late of [true, false]) {
	for (const mix of ["pLq", "ZpULq"]) takeBackRuns.push(three => mixedHairpin(late, true, true, "whole", mix, three));
}
for (const mix of ["ZCpUULq", "CZpUULq", "CpULq"]) takeBackRuns.push(three => mixedHairpin(true, true, true, "whole", mix, three));

it("PDF undo as the very next step gives back the page every take took from, on every page the mixed steps of two panes leave", async () => {
	const original = getEraserRadiusPx();
	const made = { runs: 0, lasso: 0, whole: 0 };
	try {
		setEraserRadiusPx(14);
		for (const run of takeBackRuns) {
			const one = await run(made.runs++ % 2 === 1);
			made.lasso += one.lasso;
			made.whole += one.whole;
		}
	} finally {
		setEraserRadiusPx(original);
	}
	expect(made).toEqual({ runs: 7750, lasso: 30187, whole: 30187 });
}, 300000);

function crossingInk() {
	const a = { ...line("a", 80, 100, 160), color: "#cc0000" };
	const b = { ...column("b", 110, 50, 150), color: "#0000cc" };
	return { a, b };
}

for (const action of ["idle", "remove", "split"]) {
	eraseCase("undo keeps the crossing under the other stroke after " + action, 14, async () => {
		const { a, b } = crossingInk();
		const c = line("c", 185, 300, 35);
		const { pane, peer, live, check, drag } = await erasePanes([a, b, c]);
		await check("initial", [a, b, c]);
		setEraserWholeStrokes(true);
		setTipMode("eraser");
		drag.penDown(at(320, 200), penEv(TIP));
		expect(ids(live())).toEqual(["b", "c"]);
		if (action !== "idle") {
			setEraserWholeStrokes(action === "remove");
			contact(peer.controller, [[220, 340]]);
		}
		const gap = live();
		expect(gap.at(-1)!.id).toBe("c");
		expect(gap).toHaveLength(action === "split" ? 3 : action === "remove" ? 1 : 2);
		if (action === "split") {
			expect(gap[0]!.color).toBe(b.color);
			expect(gap[0]!.points.some(p => p.x === 110 && p.y === 100)).toBe(true);
			expect(ids(gap)).not.toContain("b");
		}
		drag.penUp(penEv(TIP));
		await check("lift", gap);
		expect(undo(pane.controller)).toBe(true);
		await check("undo", [a, ...gap]);
		expect(redo(pane.controller)).toBe(true);
		await check("redo", gap);
	});
}

for (const action of ["idle", "remove-restore"]) {
	eraseCase("redo keeps both pieces under the crossing after " + action, 14, async () => {
		const { a, b } = crossingInk();
		const { pane, peer, live, check, drag } = await erasePanes([a, b]);
		await check("initial", [a, b]);
		setEraserWholeStrokes(false);
		setTipMode("eraser");
		drag.penDown(at(320, 200), penEv(TIP));
		const split = live();
		expect(split).toHaveLength(3);
		expect(split[0]!.points.some(p => p.x === 110 && p.y === 100)).toBe(true);
		expect(split[2]!.id).toBe("b");
		if (action !== "idle") {
			setEraserWholeStrokes(true);
			contact(peer.controller, [[180, 200]]);
			expect(ids(live())).toEqual(ids(split.slice(1)));
		}
		drag.penUp(penEv(TIP));
		await check("lift", action === "idle" ? split : split.slice(1));
		if (action !== "idle") {
			expect(undo(peer.controller)).toBe(true);
			await check("peer undo", split);
		}
		expect(undo(pane.controller)).toBe(true);
		await check("undo", [a, b]);
		expect(redo(pane.controller)).toBe(true);
		await check("redo", split);
	});
}

for (const action of ["forward", "reverse"]) {
	eraseCase("undo keeps new strokes in drawing order when cut " + action, 14, async () => {
		const s0 = line("s0", 120, 40, 60);
		const { pane, peer, live, check, drag } = await erasePanes([s0]);
		await check("initial", [s0]);
		setEraserWholeStrokes(false);
		setTipMode("eraser");
		drag.penDown(at(60, 40), penEv(TIP));
		setTipMode("nib");
		for (const y of [180, 320, 460]) contact(peer.controller, [[160, y], [260, y], [360, y]]);
		const gap = live();
		expect(gap).toHaveLength(4);
		await check("peer drawing", gap);
		setTipMode("eraser");
		for (const y of action === "forward" ? [180, 460] : [460, 180]) {
			drag.penRaw([at(260, y)], penEv(TIP));
		}
		drag.penUp(penEv(TIP));
		const split = live();
		expect(split).toHaveLength(6);
		expect(ids(split)).not.toContain(gap[1]!.id);
		expect(ids(split)).not.toContain(gap[3]!.id);
		expect(split[3]!.id).toBe(gap[2]!.id);
		await check("lift", split);
		expect(undo(pane.controller)).toBe(true);
		await check("undo", gap);
		expect(redo(pane.controller)).toBe(true);
		await check("redo", split);
	});
}

eraseCase("undo keeps the upper stroke above pieces split in the other pane", 14, async () => {
	const b = line("b", 80, 100, 160), a = line("a", 80, 200, 160);
	const { pane, peer, live, check, drag } = await erasePanes([b, a]);
	await check("initial", [b, a]);
	setEraserWholeStrokes(true);
	setTipMode("eraser");
	drag.penDown(at(320, 400), penEv(TIP));
	expect(ids(live())).toEqual(["b"]);
	setEraserWholeStrokes(false);
	contact(peer.controller, [[320, 200]]);
	const gap = live();
	expect(gap).toHaveLength(2);
	expect(ids(gap)).not.toContain("b");
	drag.penUp(penEv(TIP));
	await check("lift", gap);
	expect(undo(pane.controller)).toBe(true);
	await check("undo", [...gap, a]);
});

eraseCase("undo keeps a restored stroke below both neighbours", 14, async () => {
	const bottom = line("bottom", 80, 100, 40), mid = line("mid", 200, 200, 40), top = line("top", 80, 300, 40);
	const { pane, peer, live, check, drag } = await erasePanes([bottom, mid, top]);
	await check("initial", [bottom, mid, top]);
	setEraserWholeStrokes(true);
	setTipMode("eraser");
	contact(peer.controller, [[200, 200]]);
	expect(ids(live())).toEqual(["mid", "top"]);
	setEraserWholeStrokes(false);
	drag.penDown(at(200, 600), penEv(TIP));
	const cutTop = live();
	expect(cutTop).toHaveLength(3);
	expect(undo(peer.controller), "peer undo of its erase during the drag").toBe(true);
	expect(ids(live())[0]).toBe("bottom");
	drag.penRaw([at(200, 200)], penEv(TIP));
	const held = live();
	expect(ids(held)).not.toContain("bottom");
	expect(ids(held)).toContain("mid");
	drag.penUp(penEv(TIP));
	await check("lift", held);
	expect(undo(pane.controller)).toBe(true);
	await check("undo", [bottom, mid, top]);
});

eraseCase("redo returns a recovered piece to the left of its sibling in the drawing order", 14, async () => {
	const a = line("a", 80, 100, 160), top = line("top", 80, 300, 40);
	const { pane, peer, live, check, drag } = await erasePanes([a, top]);
	await check("initial", [a, top]);
	setEraserWholeStrokes(false);
	setTipMode("eraser");
	drag.penDown(at(320, 200), penEv(TIP));
	const split = live();
	expect(split).toHaveLength(3);
	expect(split[2]!.id).toBe("top");
	setEraserWholeStrokes(true);
	contact(peer.controller, [[180, 200]]);
	expect(ids(live())).toEqual(ids(split.slice(1)));
	drag.penUp(penEv(TIP));
	await check("lift", split.slice(1));
	expect(undo(peer.controller)).toBe(true);
	await check("peer undo", split);
	expect(undo(pane.controller)).toBe(true);
	await check("undo", [a, top]);
	expect(redo(pane.controller)).toBe(true);
	await check("redo", split);
});

eraseCase("undo puts a whole stroke restored during the drag back below its neighbour", 14, async () => {
	const bottom = line("bottom", 80, 100, 160), top = line("top", 80, 300, 160);
	const { pane, peer, live, check, drag } = await erasePanes([bottom, top]);
	await check("initial", [bottom, top]);
	setEraserWholeStrokes(true);
	setTipMode("eraser");
	contact(peer.controller, [[320, 200]]);
	await check("removed", [top]);
	drag.penDown(at(60, 40), penEv(TIP));
	expect(undo(peer.controller)).toBe(true);
	expect(live()).toEqual([bottom, top]);
	drag.penRaw([at(320, 200)], penEv(TIP));
	drag.penUp(penEv(TIP));
	await check("lift", [top]);
	expect(undo(pane.controller)).toBe(true);
	await check("undo", [bottom, top]);
	expect(redo(pane.controller)).toBe(true);
	await check("redo", [top]);
});

eraseCase("undo follows a lower stroke split after the eraser lifts", 14, async () => {
	const bottom = line("bottom", 80, 100, 160), top = line("top", 80, 300, 160);
	const { pane, peer, live, check } = await erasePanes([bottom, top]);
	await check("initial", [bottom, top]);
	setEraserWholeStrokes(true);
	setTipMode("eraser");
	contact(pane.controller, [[320, 600]]);
	await check("lift", [bottom]);
	setEraserWholeStrokes(false);
	contact(peer.controller, [[320, 200]]);
	const pieces = live();
	expect(pieces).toHaveLength(2);
	await check("later cut", pieces);
	expect(undo(pane.controller)).toBe(true);
	await check("undo", [...pieces, top]);
	expect(redo(pane.controller)).toBe(true);
	await check("redo", pieces);
});

for (const which of ["same", "other", "remaining"]) {
	eraseCase("undo after a revision restore returns the " + which + " stroke once", 14, async () => {
		const a = line("a", 80, 100, 160), b = line("b", 80, 300, 160);
		const { s, id, pane, live, check, drag } = await erasePanes([a, b]);
		await check("initial", [a, b]);
		setEraserWholeStrokes(false);
		setTipMode("eraser");
		drag.penDown(at(320, 200), penEv(TIP));
		expect(live()).toHaveLength(3);
		const version = which === "remaining" ? [b] : [a, b];
		expect(s.pdfStore.restoreRevision(id, paper(id, version))).toBe(true);
		s.pdfStore.save(id);
		const restored = await check("restored", version);
		drag.penRaw([at(360, which === "same" ? 200 : 600)], penEv(TIP));
		drag.penUp(penEv(TIP));
		const pieces = live();
		expect(pieces).toHaveLength(version.length + 1);
		expect(ids(pieces)).not.toContain(which === "same" ? "a" : "b");
		await check("lift", pieces);
		expect(undo(pane.controller)).toBe(true);
		expect(await check("undo", version)).toBe(restored);
		expect(redo(pane.controller)).toBe(true);
		await check("redo", pieces);
	});
}

it("a changed PDF keeps the new link when two copies finish saving during the read", async () => {
	const v = vault(), first = session(v), path = "Paper.pdf";
	const id = idOf(first, await openPane(first));
	const old = line("old", 20, 20), fresh = line("fresh", 60, 60);
	const link = group("new", fresh.id);
	const found = paper(id, [old, fresh], [link]);
	found.pdfPaths = [path, "Other.pdf", "Third.pdf"];
	const other = paper(paperId, [old]);
	other.pdfPaths = ["Other.pdf"];
	for (const page of [found, other, paper(keptId, [old])]) {
		v.adapter.externalWrite(first.store.path(page.pageId), serializePage(page));
	}
	v.local.set("handwriting-pdf-owed-leaves", JSON.stringify([
		{ id, from: paperId, path: "Other.pdf", had: [old.id] },
		{ id, from: keptId, path, had: [old.id] },
	]));
	const s = session(v), pane = await openPane(s), peer = await openPane(s);
	expect(idOf(s, pane)).toBe(id);
	expect(idOf(s, peer)).toBe(id);
	s.plugin.attachPdfPendingDeletes();

	let allowCopies!: () => void, finishRead!: () => void;
	const copies = new Promise<void>(resolve => { allowCopies = resolve; });
	const reading = new Promise<void>(resolve => { finishRead = resolve; });
	let leaving = false, captured = false;
	const paths = s.store.readPdfPaths.bind(s.store);
	vi.spyOn(s.store, "readPdfPaths").mockImplementation(async key => {
		if (key === paperId && !leaving) {
			leaving = true;
			await copies;
		}
		return paths(key);
	});
	const read = v.adapter.read.bind(v.adapter);
	vi.spyOn(v.adapter, "read").mockImplementation(async file => {
		const bytes = await read(file);
		if (leaving && !captured && file === s.store.path(keptId)) {
			captured = true;
			await reading;
		}
		return bytes;
	});
	mutate(v);
	const changed = s.plugin.onPdfModified(path);
	await Promise.all(s.resolutions);
	await vi.advanceTimersByTimeAsync(0);
	expect(leaving).toBe(true);
	expect(captured).toBe(true);
	allowCopies();
	await vi.runAllTimersAsync();
	await s.store.flush();
	for (const key of [paperId, keptId]) expect(fileLinks(v, s, key)).toEqual([link]);
	expect(s.pdfStore.inkReady(keptId)).toBe(false);
	finishRead();
	await changed;
	const now = idOf(s, pane);
	expect(now).not.toBe(id);
	expect(idOf(s, peer)).toBe(now);
	const saved = await savedAfterErase(v, s, now);
	expect(ids(saved.strokes)).toEqual([old.id, fresh.id]);
	expect.soft(fileLinks(v, s, now)).toEqual([link]);
	const reopened = session(v);
	await reopened.pdfStore.ensureLoaded(now);
	expect(reopened.pdfStore.links(now)).toEqual([link]);
});

type ReplayPanes = Awaited<ReturnType<typeof erasePanes>>;

function eraseAt(pane: Pane, x: number, y: number, whole: boolean) {
	setTipMode("eraser");
	setEraserWholeStrokes(whole);
	contact(pane.controller, [[x, y]]);
}

function drawAcross(pane: Pane, y: number) {
	setTipMode("nib");
	contact(pane.controller, Array.from({ length: 33 }, (_, i) => [160 + i * 10, y] as const));
}

async function readInk(h: ReplayPanes, strokes: InkStroke[], adopt: boolean, links: PdfLink[] = []) {
	const { v, s, id } = h;
	await vi.runAllTimersAsync();
	await s.store.flush();
	v.adapter.externalWrite(s.store.path(id), paperBytes(paper(id, strokes), links));
	if (adopt) expect((await s.pdfStore.adoptExternal(id, () => true)).outcome).toBe("adopted");
	else expect(await s.pdfStore.reloadExternal(id)).toBe(true);
	expect(ids(h.live())).toEqual(ids(strokes));
}

for (const side of ["alone", "undo", "redo"]) {
	for (const change of ["split", "erase", "unchanged"]) {
		eraseCase("redo of a whole erase with another drawing on " + side + " after " + change, 14, async () => {
			const x = line("X", 80, 100, 160);
			const { pane, peer, live, check } = await erasePanes([x]);
			const c = pane.controller;
			await check("initial", [x]);
			if (side === "undo") drawAcross(pane, 380);
			eraseAt(pane, 320, 200, true);
			if (side === "redo") drawAcross(pane, 380);
			const y = live();
			expect(y).toHaveLength(side === "alone" ? 0 : 1);
			if (side === "redo") expect(undo(c)).toBe(true);
			expect(undo(c)).toBe(true);
			const keep = side === "undo" ? y : [];
			await check("undo erase", [x, ...keep]);
			if (change !== "unchanged") eraseAt(peer, 320, 200, change === "erase");
			const parts = live().filter(st => !y.includes(st));
			expect(parts).toHaveLength(change === "split" ? 2 : change === "erase" ? 0 : 1);
			const bytes = await check("peer saved", [...parts, ...keep]);
			expect(redo(c)).toBe(true);
			if (change === "unchanged") {
				await check("redo", keep);
				expect(undo(c)).toBe(true);
				await check("undo again", [x, ...keep]);
				return;
			}
			expect(await check("refusal", [...parts, ...keep])).toBe(bytes);
			expect.soft(undo(c)).toBe(side === "undo");
			const after = await check("next undo", parts);
			if (side !== "undo") expect.soft(after).toBe(bytes);
			expect(undo(c)).toBe(false);
			if (side !== "alone") {
				expect(redo(c)).toBe(true);
				await check("unrelated drawing", side === "redo" ? [...y, ...parts] : [...parts, ...y]);
			}
			expect(redo(c)).toBe(false);
		});
	}
}

for (const forward of [false, true]) {
	eraseCase("a newer colour survives a refused " + (forward ? "redo" : "undo"), 14, async () => {
		const a = { ...line("a", 80, 100), color: "#000000" };
		const { pane, peer, check } = await erasePanes([a]);
		const paint = (p: Pane, color: string) => expect(p.controller.recolourInk(["a"], "pen", color)).toBe(true);
		paint(pane, "#ff0000");
		if (forward) expect(undo(pane.controller)).toBe(true);
		paint(peer, "#0000ff");
		const color = forward ? "#ff0000" : "#000000";
		paint(peer, color);
		const bytes = await check("peer colour", [{ ...a, color }]);
		(forward ? redo : undo)(pane.controller);
		(forward ? undo : redo)(pane.controller);
		expect(await check("opposite command", [{ ...a, color }])).toBe(bytes);
	});
}

for (const action of ["split", "erase", "both"]) {
	eraseCase("redo refuses an incomplete lasso deletion after " + action, 14, async () => {
		const a = line("a", 80, 100, 160), b = line("b", 80, 170, 160);
		const { s, pane, peer, live, check } = await erasePanes([a, b]);
		select(pane, [a, b]);
		expect(pane.controller.deleteSelection()).toBe(true);
		expect(undo(pane.controller)).toBe(true);
		await check("undo", [a, b]);
		eraseAt(peer, 320, 200, action !== "split");
		if (action === "both") eraseAt(peer, 320, 340, true);
		const expected = live();
		expect(expected).toHaveLength(action === "split" ? 3 : action === "both" ? 0 : 1);
		const bytes = await check("peer", expected);
		const writes = vi.spyOn(s.pdfStore, "replaceAll");
		redo(pane.controller);
		expect.soft(writes).not.toHaveBeenCalled();
		expect.soft(pane.controller.history.depth).toEqual({ done: 0, undone: 0 });
		expect(await check("no partial removal", expected)).toBe(bytes);
	});
}

for (const action of ["trim", "split"]) {
	for (const mode of ["direct", "reload", "adopt"]) {
		eraseCase("the crossing stays above a " + action + " after " + mode, 14, async () => {
			const { a, b } = crossingInk();
			const h = await erasePanes([a, b]);
			const { pane, peer, live, check } = h;
			await check("initial", [a, b]);
			eraseAt(pane, 220, 340, true);
			await check("upper erased", [a]);
			eraseAt(peer, action === "trim" ? 478 : 320, 200, false);
			const lower = live();
			expect(lower).toHaveLength(action === "trim" ? 1 : 2);
			expect(ids(lower)).not.toContain(a.id);
			await check("lower cut", lower);
			const rest = mode === "direct" ? [] : [{ ...line("other", 50, 80), page: 2 }];
			if (rest.length) {
				await readInk(h, [...lower, ...rest], mode === "adopt");
				expect(live()[0]).not.toBe(lower[0]);
			}
			for (const forward of [false, true, false]) {
				expect((forward ? redo : undo)(pane.controller)).toBe(true);
				await check(forward ? "redo" : "undo", [...lower, ...forward ? [] : [b], ...rest]);
			}
		});
	}
}

for (const depth of [1, 2]) {
	eraseCase("a restored crossing stays above the parent after " + depth + " cuts", 14, async () => {
		const { a, b } = crossingInk();
		const { pane, peer, id, live, check } = await erasePanes([a, b]);
		eraseAt(peer, 320, 200, false);
		if (depth === 2) {
			eraseAt(peer, 260, 200, false);
			const other = { ...line("other", 40, 60), page: 2 };
			peer.controller.emit({ type: "add", path: id, strokes: [other] });
		}
		expect(live()).toHaveLength(depth === 1 ? 3 : 5);
		eraseAt(pane, 220, 340, true);
		for (let i = 0; i < (depth === 1 ? 1 : 3); i++) expect(undo(peer.controller)).toBe(true);
		await check("parent restored", [a]);
		expect(undo(pane.controller)).toBe(true);
		await check("crossing restored", [a, b]);
	});
}

for (const other of [true, false]) {
	eraseCase("redo keeps the later crossing on top in " + (other ? "another pane" : "one pane"), 14, async () => {
		const a = line("A", 80, 30, 160);
		const { pane, peer, live, check } = await erasePanes([a]);
		const old = getInkColorHex("pen");
		try {
			setInkColorHex("pen", "#cc0000");
			drawAcross(pane, 200);
			setInkColorHex("pen", "#0000cc");
			contact(other ? peer.controller : pane.controller, Array.from({ length: 33 }, (_, i) => [220, 120 + i * 10] as const));
			const before = live();
			expect(before.map(s => s.color).slice(1)).toEqual(["#cc0000", "#0000cc"]);
			await check("both", before);
			expect(undo(pane.controller)).toBe(true);
			await check("first undo", [a, before[other ? 2 : 1]!]);
			expect(redo(pane.controller)).toBe(true);
			await check("both again", before);
		} finally {
			setInkColorHex("pen", old);
		}
	});
}

for (const acrossPages of [true, false]) {
	for (const split of acrossPages ? [false] : [true, false]) {
		const change = acrossPages ? "another page was erased" : split ? "the lower stroke split" : "the lower stroke was erased";
		eraseCase("undo of lasso delete keeps depth after " + change, 14, async () => {
			const page = acrossPages ? 2 : 1;
			const low = line("low", 80, 40, 160);
			const r = { ...line("red", 80, 100, 160), page, color: "#cc0000" };
			const b = { ...column("blue", 110, 50, 150), page, color: "#0000cc" };
			const { id, pane, peer, live, check } = await erasePanes([low, r, b]);
			await check("initial", [low, r, b]);
			if (acrossPages) expect(pane.controller.emit({ type: "remove", path: id, strokes: [r], indices: [1] })).toBe(true);
			else {
				select(pane, [r]);
				expect(pane.controller.deleteSelection()).toBe(true);
			}
			await check("deleted", [low, b]);
			eraseAt(peer, 320, 80, !split);
			const parts = live().filter(st => st.id !== b.id);
			expect(parts).toHaveLength(split ? 2 : 0);
			await check("peer changed", [...parts, b]);
			expect(undo(pane.controller)).toBe(true);
			await check("restored", [...parts, r, b]);
		});
	}
}

async function checkLinkedInk(h: ReplayPanes, expected: InkStroke[], links: PdfLink[]) {
	const { s, v, id } = h;
	await vi.runAllTimersAsync();
	await s.store.flush();
	const raw = JSON.parse(v.adapter.files.get(s.store.path(id))!);
	const fresh = session(v);
	await fresh.pdfStore.ensureLoaded(id);
	const pack = (strokes: InkStroke[]) => JSON.parse(serializePage(paper(id, strokes))).strokes;
	expect.soft(pack(h.live())).toEqual(pack(expected));
	expect.soft(raw.strokes).toEqual(pack(expected));
	expect.soft(pack([...fresh.pdfStore.strokes(id)])).toEqual(pack(expected));
	const shown = (groups: readonly PdfLink[]) => groups.map(g => ({
		...g, strokeIds: g.strokeIds.filter(key => ids(expected).includes(key)).sort(),
	})).filter(g => g.strokeIds.length);
	for (const groups of [s.links.links(id), fileLinks(v, s, id), fresh.links.links(id)]) {
		expect.soft(shown(groups)).toEqual(shown(links));
	}
}

async function readLinks(h: ReplayPanes, adopt = false) {
	await vi.runAllTimersAsync();
	await h.s.store.flush();
	if (adopt) {
		const links = fileLinks(h.v, h.s, h.id);
		await readInk(h, [...h.live(), { ...line("other", 90, 50), page: 2 }], true, links);
	} else await h.s.pdfStore.reloadExternal(h.id);
}

for (const mode of ["before", "between", "adopt", "clear", "move", "redo", "second link", "nested", "both", "direct"]) {
	eraseCase("restored pieces keep their current target through " + mode, 14, async () => {
		const a = line("a", 80, 100, 160);
		const rest = mode === "second link" ? [line("b", 80, 260), line("c", 80, 290)] : [];
		const h = await erasePanes([a, ...rest]);
		const { pane, peer, s, id, live } = h;
		const first = await linkStrokes(s, pane, [a]);
		const extra = rest.length ? [await linkStrokes(s, peer, rest, "Note3.md")] : [];
		eraseAt(pane, 320, 200, false);
		const parts = live().slice(0, 2);
		expect(parts).toHaveLength(2);
		if (mode === "nested") eraseAt(pane, 260, 200, false);
		const cut = live().filter(st => !rest.includes(st));
		expect(cut).toHaveLength(mode === "nested" ? 3 : 2);
		eraseAt(pane, 208, 200, true);
		const remaining = cut.slice(1);
		const members = (strokes: InkStroke[]) => [{ ...first, strokeIds: ids(strokes) }, ...extra];
		await checkLinkedInk(h, [...remaining, ...rest], members(remaining));
		if (mode !== "between" && mode !== "direct") await readLinks(h, mode === "adopt");
		if (mode === "adopt") rest.push(live().at(-1)!);
		if (mode === "clear") expect(s.pdfStore.putLinks(id, [])).toBe(true);
		const moved = mode === "move" ? [await linkStrokes(s, peer, remaining, "Note2.md")] : [];
		const expectGroup = (strokes: InkStroke[]) => {
			if (mode === "second link") expect.soft(linkIn(s, id, extra[0]!.id)).toEqual(extra[0]);
			return checkLinkedInk(h, [...strokes, ...rest], mode === "move" || mode === "clear" ? moved : members(strokes));
		};
		expect(undo(pane.controller)).toBe(true);
		await expectGroup(cut);
		if (mode === "between" || mode === "both") await readLinks(h);
		if (mode === "nested") {
			expect(undo(pane.controller)).toBe(true);
			await expectGroup(parts);
		}
		expect(undo(pane.controller)).toBe(true);
		await expectGroup([a]);
		if (mode === "redo" || mode === "direct") {
			expect(redo(pane.controller)).toBe(true);
			await expectGroup(parts);
			expect(redo(pane.controller)).toBe(true);
			await expectGroup(remaining);
		}
	});
}

for (const when of ["before", "between", "after"]) {
	eraseCase("a link on another page arrives " + when + " two undos", 14, async () => {
		const h = await erasePanes([]);
		const { id, pane, peer, s } = h;
		const a = line("a", 80, 100), b = line("b", 80, 200);
		const t = { ...line("t", 80, 100), page: 2 }, u = { ...line("u", 80, 200), page: 2 };
		const draw = (p: Pane, st: InkStroke) => expect(p.controller.emit({ type: "add", path: id, strokes: [st] })).toBe(true);
		draw(pane, a);
		const ours = await linkStrokes(s, pane, [a]);
		draw(pane, b);
		let theirs: PdfLink;
		const other = async () => {
			draw(peer, t);
			peer.controller.selectionPage = 2;
			peer.controller.selected = [t.id];
			expect(await pick(peer, "Note2.md")).toBe("linked");
			theirs = s.links.links(id).at(-1)!;
			draw(peer, u);
		};
		if (when === "before") await other();
		expect(undo(pane.controller)).toBe(true);
		if (when === "between") await other();
		expect(undo(pane.controller)).toBe(true);
		if (when === "after") await other();
		await checkLinkedInk(h, [a, t, u], [theirs!]);
		expect(redo(pane.controller)).toBe(true);
		await checkLinkedInk(h, [a, t, u], [ours, theirs!]);
	});
}

for (const split of [true, false]) {
	eraseCase("redo cannot link a missing drawing after an external " + (split ? "cut" : "erase"), 14, async () => {
		const h = await erasePanes([]);
		const { pane, s, id, v } = h;
		const a = line("a", 80, 100, 160);
		pane.controller.emit({ type: "add", path: id, strokes: [a] });
		await linkStrokes(s, pane, [a]);
		expect(undo(pane.controller)).toBe(true);
		const incoming = split ? [line("p", 80, 100), line("q", 200, 100)] : [];
		await readInk(h, incoming, true);
		const bytes = v.adapter.files.get(s.store.path(id));
		undo(pane.controller);
		redo(pane.controller);
		redo(pane.controller);
		await checkLinkedInk(h, incoming, []);
		expect(fileLinks(v, s, id)).toEqual([]);
		expect(v.adapter.files.get(s.store.path(id))).toBe(bytes);
		expect(pane.controller.history.depth).toEqual({ done: 0, undone: 0 });
	});
}

for (const adopt of [false, true]) {
	for (const together of [false, true]) {
		eraseCase("whole erase keeps a " + (together ? "group" : "single") + " link on " + (adopt ? "adoption" : "reload"), 14, async () => {
			const a = line("a", 80, 100, 160);
			const strokes = together ? [a, line("b", 80, 140)] : [a];
			const other = { ...line("other", 50, 50), page: 2 };
			const h = await erasePanes([...strokes, other]);
			const made = await linkStrokes(h.s, h.pane, strokes);
			eraseAt(h.pane, 320, 200, true);
			const changed = { ...line("other", 90, 50), page: 2 };
			await h.s.store.flush();
			await readInk(h, [...strokes.slice(1), changed], adopt, fileLinks(h.v, h.s, h.id));
			expect(undo(h.pane.controller)).toBe(true);
			await checkLinkedInk(h, [...strokes, changed], [made]);
		});
	}
}

for (const mode of ["all", "nested", "one", "separate", "reverse"]) {
	eraseCase("undo follows the link on the pieces after editing " + mode, 14, async () => {
		const a = line("a", 80, 100, 160);
		const initial = mode === "reverse" ? [a, line("b", 80, 170, 160)] : [a];
		const h = await erasePanes(initial);
		const { pane, peer, s, id, live } = h;
		const made = mode === "one" ? null : await linkStrokes(s, pane, initial);
		eraseAt(pane, 320, 200, false);
		const parts = live().slice(0, 2);
		expect(parts).toHaveLength(2);
		if (mode === "reverse") {
			eraseAt(pane, 320, 340, false);
			const links = fileLinksAfterCuts();
			function fileLinksAfterCuts() {
				const [link] = s.links.links(id);
				return [{ ...link!, strokeIds: [...link!.strokeIds].reverse() }];
			}
			await readInk(h, live(), true, links);
			for (let i = 0; i < 3; i++) expect(undo(pane.controller)).toBe(true);
			await checkLinkedInk(h, initial, []);
			return;
		}
		if (mode === "nested") {
			eraseAt(pane, 260, 200, false);
			expect(live()).toHaveLength(3);
			expect(undo(pane.controller)).toBe(true);
		}
		const owner = mode === "separate" ? pane : peer;
		owner.controller.selectionPage = 1;
		owner.controller.selected = ids(mode === "one" || mode === "separate" ? [parts[0]!] : parts);
		expect(await pick(owner, "Note2.md")).toBe("linked");
		const next = s.links.links(id).at(-1)!;
		expect(next.target.path).toBe("Note2.md");
		if (mode === "separate") {
			await readLinks(h, true);
			expect(undo(pane.controller)).toBe(true);
			await checkLinkedInk(h, [...parts, live().at(-1)!], [{ ...made!, strokeIds: ids(parts) }]);
			return;
		}
		if (made) expect.soft(linkIn(s, id, made.id)).toBeUndefined();
		expect(undo(pane.controller)).toBe(true);
		if (mode === "one") {
			await checkLinkedInk(h, [a], []);
			await readLinks(h);
			expect(redo(pane.controller)).toBe(true);
			await checkLinkedInk(h, parts, [next]);
			expect(undo(pane.controller)).toBe(true);
			drawAcross(pane, 400);
			await checkLinkedInk(h, [a, live().at(-1)!], []);
			expect(fileLinks(h.v, s, id)).toEqual([]);
		} else await checkLinkedInk(h, [a], [{ ...next, strokeIds: [a.id] }]);
	});
}

async function settingsPage(seed: RenamePair[] = []) {
	const v = vault();
	v.notes.add("A.md");
	v.data.current = { linkRenames: seed };
	const h = await linkedPaper(v, "A.md");
	const p = h.s.plugin;
	Object.assign(p, { applyRuntimeSettings: () => {}, applyPaper: () => {}, refreshSettingSurfaces: () => {} });
	const hold = () => {
		const old = structuredClone(v.data.current);
		let release!: (value: unknown) => void;
		const load = vi.spyOn(p, "loadData").mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
		return { load, release: () => release(old) };
	};
	const opened = async (restart = false) => {
		const current = restart ? session(v) : h.s;
		const pane = restart ? await openPane(current) : h.pane;
		const calls = vi.mocked(pickLinkTarget).mock.calls.length;
		vi.mocked(pickLinkTarget).mockResolvedValue(null);
		await clickTag(pane, h.made.id);
		expect.soft(current.app.workspace.openLinkText).toHaveBeenCalledWith("B.md", "Paper.pdf", false);
		expect.soft(vi.mocked(pickLinkTarget).mock.calls.length).toBe(calls);
	};
	return { ...h, v, p, hold, opened };
}

for (const when of ["late", "early", "earlier pair", "newer", "retry", "restart", "no poll"]) {
	it("a renamed note opens after a settings read with " + when, async () => {
		const seed: RenamePair[] = when === "earlier pair" ? [["X.md", "Y.md"]] : [];
		const { s, v, p, hold, opened, id } = await settingsPage(seed);
		const bytes = v.adapter.files.get(s.store.path(id));
		const wait = when !== "newer" && when !== "no poll" ? hold() : null;
		const poll = wait && p.onExternalSettingsChange();
		if (when === "early") { wait!.release(); await poll; }
		await s.renameNote("A.md", "B.md");
		if (when === "retry") {
			const fail = new Error("write failed");
			vi.spyOn(p, "saveData").mockRejectedValueOnce(fail);
			await expect(p.flushSettings()).rejects.toBe(fail);
		} else await settingsSaved(s);
		const expected = [...seed, ["A.md", "B.md"]];
		if (when === "newer") {
			expected.push(["X.md", "Y.md"]);
			v.data.current = { ...v.data.current, linkRenames: expected };
			await p.onExternalSettingsChange();
		}
		if (wait && when !== "early") {
			wait.release();
			await poll;
			if (when === "retry") await settingsSaved(s);
		}
		expect(v.data.current?.linkRenames).toEqual(expected);
		if (when !== "restart") {
			expect.soft(p.settings.linkRenames).toEqual(expected);
			expect.soft(p.settingsBaseline.linkRenames).toEqual(expected);
		}
		await opened(when === "restart");
		expect(v.adapter.files.get(s.store.path(id))).toBe(bytes);
	});
}

for (const key of ["pen colour", "ink folder", "smoothing", "newer file", "unreadable retry"]) {
	it("a late read leaves saved ink alone for " + key, async () => {
		const { s, v, p, hold } = await settingsPage();
		const prior = inkShapingEnabled();
		const oldPath = s.store.path("other");
		const sample = line("curve", 10, 30);
		sample.points[6]!.y += 8;
		const shape = () => centerlineSmoothed(false) ? flattenStrokeShaped(sample.points, DEFAULT_PEN, 1) : sample.points;
		p.applyRuntimeSettings = () => setInkShaping(p.settings.inkSmoothing);
		try {
			const wait = hold();
			const poll = p.onExternalSettingsChange();
			p.settings.inkColors.pen = "#aa1122";
			p.settings.inkFolder = "Written";
			s.store.useInkFolder("Written");
			p.settings.inkSmoothing = false;
			p.applyRuntimeSettings();
			p.settingsDirty = true;
			await p.flushSettings();
			expect(v.data.current).toMatchObject({ inkFolder: "Written", inkSmoothing: false });
			const saved = structuredClone(shape());
			if (key === "unreadable retry") {
				p.settingsReadFailed = true;
				wait.load.mockResolvedValueOnce(undefined);
			}
			const reads = wait.load.mock.calls.length;
			wait.release();
			await poll;
			if (key === "newer file") {
				v.data.current = { ...v.data.current, inkFolder: "Peer", inkSmoothing: true };
				await p.onExternalSettingsChange();
				expect(p.settings).toMatchObject({ inkFolder: "Peer", inkSmoothing: true });
				expect(s.store.path("other")).toContain("Peer/");
				return;
			}
			if (key === "pen colour") {
				expect.soft(p.settings.inkColors.pen).toBe("#aa1122");
				p.settingsDirty = true;
				await p.flushSettings();
				expect(v.data.current?.inkColors).toMatchObject({ pen: "#aa1122" });
			} else if (key === "ink folder") {
				s.store.schedule("other", paper("other", [sample]));
				await s.store.flush();
				expect.soft(v.adapter.files.has(oldPath)).toBe(false);
				expect(s.store.path("other")).toContain("Written/");
				expect(v.adapter.files.has(s.store.path("other"))).toBe(true);
			} else if (key === "smoothing") {
				expect(shape()).toEqual(saved);
			} else {
				expect(p.settingsReadFailed).toBe(true);
				expect(p.settingsBaseline).toMatchObject({ inkFolder: "Written", inkSmoothing: false });
			}
			expect(wait.load.mock.calls.length).toBe(reads + (key === "pen colour" ? 2 : 1));
		} finally {
			setInkShaping(prior);
		}
	});
}

for (const saving of [false, true]) {
	it("a newer rename wins over a held " + (saving ? "save read" : "settings read"), async () => {
		const { s, v, p, hold, opened } = await settingsPage();
		const wait = hold();
		if (saving) {
			p.settings.inkColors.pen = "#aa1122";
			p.settingsDirty = true;
		}
		const pending = saving ? p.flushSettings() : p.onExternalSettingsChange();
		await vi.advanceTimersByTimeAsync(0);
		expect(wait.load).toHaveBeenCalledOnce();
		v.notes.delete("A.md");
		v.notes.add("B.md");
		const sent = [["A.md", "B.md"]];
		v.data.current = { linkRenames: sent };
		await p.onExternalSettingsChange();
		wait.release();
		await pending;
		await settingsSaved(s);
		expect.soft(p.settings.linkRenames).toEqual(sent);
		expect.soft(p.settingsBaseline.linkRenames).toEqual(sent);
		expect.soft(v.data.current?.linkRenames).toEqual(sent);
		await opened();
		await opened(true);
	});
}

it("a rename conflict keeps the unrelated target and retries the local rename", async () => {
	const { s, v, p, opened } = await settingsPage();
	v.notes.add("X.md");
	const pane = await openPane(s);
	const x = line("x", 100, 180);
	s.pdfStore.commit(idOf(s, pane), x);
	const second = await linkStrokes(s, pane, [x], "X.md");
	await s.renameNote("A.md", "B.md");
	const fail = new Error("write failed");
	vi.spyOn(p, "saveData").mockRejectedValueOnce(fail);
	await expect(p.flushSettings()).rejects.toBe(fail);
	v.notes.delete("X.md");
	v.notes.add("Y.md");
	v.data.current = { linkRenames: [["A.md", "C.md"], ["C.md", "A.md"], ["X.md", "Y.md"]] };
	await p.onExternalSettingsChange();
	await settingsSaved(s);
	await clickTag(pane, second.id);
	expect.soft(s.app.workspace.openLinkText).toHaveBeenCalledWith("Y.md", "Paper.pdf", false);
	expect.soft(v.data.current?.linkRenames).toContainEqual(["A.md", "B.md"]);
	await opened(true);
});

for (const scenario of ["crossing", "same stroke", "second stroke"]) {
	for (const change of ["split", "erase", "unchanged"]) {
		for (const read of [false, true]) {
			eraseCase("two undos preserve a " + scenario + " after " + change + (read ? " and reload" : ""), 14, async () => {
				const a = line("start", 80, 30, 160);
				const h = await erasePanes([a]);
				const { pane, peer, check, live } = h;
				const old = getInkColorHex("pen");
				try {
					setInkColorHex("pen", "#cc0000");
					drawAcross(pane, 200);
					const b = live()[1]!;
					setInkColorHex("pen", "#0000cc");
					if (scenario === "crossing") {
						contact(pane.controller, Array.from({ length: 33 }, (_, i) => [220, 120 + i * 10] as const));
					} else if (scenario === "same stroke") eraseAt(pane, 320, 200, false);
					else drawAcross(pane, 360);
					const own = live();
					expect(own).toHaveLength(3);
					if (change !== "unchanged") {
						const [x, y] = scenario === "crossing" ? [220, 340] : scenario === "same stroke" ? [224, 200] : [320, 360];
						eraseAt(peer, x!, y!, change === "erase");
					}
					const shared = live();
					expect(shared).toHaveLength(change === "split" ? 4 : change === "erase" ? 2 : 3);
					await check("peer saved", shared);
					const rest = read ? [{ ...line("pageTwo", 80, 100), page: 2 }] : [];
					if (read) await readInk(h, [...shared, ...rest], false);
					const smaller = shared.filter(st => st.id !== b.id);
					const control = [[a, b], [a], [a, b], own];
					const steps = change === "unchanged" ? control : [shared, smaller, shared, shared];
					for (const [i, run] of [undo, undo, redo, redo].entries()) {
						run(pane.controller);
						await check("command " + i, [...steps[i]!, ...rest]);
					}
				} finally {
					setInkColorHex("pen", old);
				}
			});
		}
	}
}

for (const retire of ["fork", "clear", "evict"]) {
	eraseCase("an abandoned link leaves the other pane's redo available on " + retire, 14, async () => {
		const a = line("a", 80, 100, 160), b = line("b", 80, 200, 160);
		const h = await erasePanes([a, b]);
		const { pane, peer, s, id, live, v } = h;
		const editor = await openPane(s);
		eraseAt(peer, 320, 400, false);
		const pieces = live().slice(1);
		expect(pieces).toHaveLength(2);
		const linkPiece = async (piece: InkStroke) => {
			editor.controller.selectionPage = 1;
			editor.controller.selected = [piece.id];
			expect(await pick(editor, "Note2.md")).toBe("linked");
			return s.links.links(id).at(-1)!;
		};
		const keep = await linkPiece(pieces[0]!);
		expect(undo(peer.controller)).toBe(true);
		if (retire === "evict") {
			await linkStrokes(s, editor, [a]);
			eraseAt(pane, 320, 200, true);
			for (let i = 0; i < 100; i++) pane.controller.emit({ type: "add", path: id, strokes: [line("extra" + i, 10, i)] });
		} else {
			eraseAt(pane, 320, 200, false);
			await linkPiece(live()[0]!);
			expect(undo(pane.controller)).toBe(true);
			await readLinks(h);
			if (retire === "clear") pane.controller.history.clear();
			else drawAcross(pane, 550);
		}
		await vi.runAllTimersAsync();
		await s.store.flush();
		expect.soft(fileLinks(v, s, id)).toEqual([keep]);
		expect(redo(peer.controller)).toBe(true);
		await checkLinkedInk(h, live(), [keep]);
		expect.soft(fileLinks(v, s, id)).toEqual([keep]);
	});
}

for (const moved of [false, true]) {
	eraseCase("the other pane saves only visible members " + (moved ? "on a new link" : "under the same link"), 14, async () => {
		const a = line("a", 80, 100, 160), b = line("b", 80, 170, 160);
		const h = await erasePanes([a, b]);
		const { s, id, pane } = h;
		const made = await linkStrokes(s, pane, [a, b]);
		eraseAt(pane, 320, 200, true);
		await checkLinkedInk(h, [b], [made]);
		const saved = { ...made, id: moved ? "different" : made.id, strokeIds: [b.id] };
		await readInk(h, [b], true, [saved]);
		expect(undo(pane.controller)).toBe(true);
		await checkLinkedInk(h, [a, b], [moved ? saved : made]);
	});
}

for (const adopt of [false, true]) {
	for (const change of ["relink", "two cuts"]) {
		eraseCase("editing another page preserves undo after " + change + " and " + (adopt ? "adoption" : "reload"), 14, async () => {
			const a = line("a", 80, 100, 160), b = line("b", 80, 170, 160);
			const group = change === "relink" ? [a] : [a, b];
			const other = { ...line("other", 50, 50), page: 2 };
			const h = await erasePanes([...group, other]);
			const { pane, s, v, id, live } = h;
			const first = await linkStrokes(s, pane, group, "Note1.md");
			eraseAt(pane, 320, 200, false);
			const parts = live().slice(0, 2);
			expect(live()).toHaveLength(group.length + 2);
			if (change === "relink") await linkStrokes(s, pane, [parts[0]!], "Note2.md");
			else eraseAt(pane, 320, 340, false);
			await vi.runAllTimersAsync();
			await s.store.flush();
			const changed = { ...line("other", 90, 50), page: 2 };
			const pieces = live().filter(st => st.page === 1);
			expect(pieces).toHaveLength(change === "relink" ? 2 : 4);
			await readInk(h, [...pieces, changed], adopt, fileLinks(v, s, id));
			expect(undo(pane.controller)).toBe(true);
			if (change === "relink") {
				await checkLinkedInk(h, [...parts, changed], [{ ...first, strokeIds: ids(parts) }]);
			} else {
				await checkLinkedInk(h, [...parts, b, changed], [{ ...first, strokeIds: ids([...parts, b]) }]);
				expect(undo(pane.controller)).toBe(true);
				await checkLinkedInk(h, [a, b, changed], [first]);
				expect(undo(pane.controller)).toBe(true);
				await checkLinkedInk(h, [a, b, changed], []);
			}
		});
	}
}

eraseCase("redo keeps the saved order across interleaved pages", 14, async () => {
	const h = await erasePanes([]);
	const { pane, id, check } = h;
	const a = line("a", 80, 100), b = { ...line("b", 80, 120), page: 2 }, c = line("c", 80, 160);
	for (const st of [a, b, c]) expect(pane.controller.emit({ type: "add", path: id, strokes: [st] })).toBe(true);
	await check("drawn", [a, b, c]);
	expect(undo(pane.controller)).toBe(true);
	await check("undo", [a, b]);
	expect(redo(pane.controller)).toBe(true);
	await check("redo", [a, b, c]);
});

eraseCase("undoing a target repair leaves both coincident tags in place", 14, async () => {
	const u = line("u", 90, 260), a = line("a", 90, 100), b = line("b", 90, 100);
	const h = await erasePanes([u, a, b]);
	const { s, pane, peer, id, check } = h;
	const first = { ...group("a-link", a.id), target: { path: "Gone.md" } }, second = group("b-link", b.id);
	expect(s.pdfStore.setLinks(id, [group("u-link", u.id), first, second])).toBe(true);
	const point = tagAt(peer.controller, first.id)!;
	expect(point).not.toBeNull();
	vi.mocked(pickLinkTarget).mockResolvedValueOnce(noteFile("Note2.md"));
	await clickTag(peer, first.id);
	const repaired = { ...first, target: { path: "Note2.md" } };
	expect(s.links.links(id)[1]).toEqual(repaired);
	const moved = await linkStrokes(s, pane, [u], "Note2.md");
	await check("peer relink", [u, a, b], [repaired, second, moved]);
	expect(undo(peer.controller)).toBe(true);
	expect.soft(api(peer.controller).pdfLinkChromeAt(1, point)).toBe(first.id);
	await check("undo repair", [u, a, b], [first, second, moved]);
	expect(redo(peer.controller)).toBe(true);
	expect.soft(api(peer.controller).pdfLinkChromeAt(1, point)).toBe(first.id);
	await check("redo repair", [u, a, b], [repaired, second, moved]);
});

eraseCase("closing the last pane that could restore ink prevents an empty link", 14, async () => {
	const a = line("a", 80, 100);
	const { pane, peer, s, id, v, check } = await erasePanes([a]);
	await linkStrokes(s, peer, [a]);
	select(pane, [a]);
	expect(pane.controller.deleteSelection()).toBe(true);
	expect(undo(peer.controller)).toBe(true);
	const bytes = await check("link removed", []);
	pane.controller.unmount();
	expect(pane.controller.history.depth).toEqual({ done: 0, undone: 0 });
	expect(redo(peer.controller)).toBe(true);
	await check("no ink step left", []);
	expect(fileLinks(v, s, id)).toEqual([]);
	expect(v.adapter.files.get(s.store.path(id))).toBe(bytes);
});

eraseCase("undo restores the original link after two reads of visible pieces", 14, async () => {
	const a = line("a", 80, 100, 160), other = { ...line("other", 50, 50), page: 2 };
	const h = await erasePanes([a, other]);
	const { pane, s, id, live } = h;
	const first = await linkStrokes(s, pane, [a]);
	eraseAt(pane, 320, 200, false);
	const parts = live().slice(0, 2);
	expect(live()).toHaveLength(3);
	const next = await linkStrokes(s, pane, [parts[0]!], "Note2.md");
	const visible = [{ ...first, strokeIds: [parts[1]!.id] }, next];
	const changed = { ...line("other", 120, 50), page: 2 };
	for (const update of [{ ...line("other", 90, 50), page: 2 }, changed]) {
		await readInk(h, [...parts, update], true, visible);
		await checkLinkedInk(h, [...parts, update], visible);
	}
	expect(undo(pane.controller)).toBe(true);
	await checkLinkedInk(h, [...parts, changed], [{ ...first, strokeIds: ids(parts) }]);
	expect(redo(pane.controller)).toBe(true);
	await checkLinkedInk(h, [...parts, changed], visible);
});

async function settlePaper(s: Session) {
	await vi.runAllTimersAsync();
	await s.store.flush();
}

async function reopenPaper(v: Vault) {
	const s = session(v), pane = await openPane(s), id = idOf(s, pane);
	await s.pdfStore.ensureLoaded(id);
	return { s, pane, id };
}

for (const cold of [true, false]) {
	for (const other of [true, false]) {
		eraseCase("undo puts the original note back on both cut pieces " +
			(cold ? "after reopening" : "in session") + (other ? " across panes" : " in one pane"), 14, async () => {
			const v = vault(), seed = await reopenPaper(v), x = line("X", 80, 100, 160);
			seed.s.pdfStore.commit(seed.id, x);
			const original = await linkStrokes(seed.s, seed.pane, [x]);
			await settlePaper(seed.s);
			if (cold) seed.pane.controller.unmount();
			const { s, pane, id } = cold ? await reopenPaper(v) : seed;
			expect(pane.controller.history.depth.done).toBe(cold ? 0 : 1);
			const owner = other ? await openPane(s) : pane;
			eraseAt(pane, 320, 200, false);
			const pieces = [...s.pdfStore.strokes(id)];
			expect(pieces).toHaveLength(2);
			await settlePaper(s);
			const prior = fileLinks(v, s, id);
			expect(prior).toEqual([{ ...original, strokeIds: ["X", ...ids(pieces)] }]);
			const next = await linkStrokes(s, owner, pieces, "Note2.md");
			await settlePaper(s);
			expect(fileLinks(v, s, id)).toEqual([next]);
			expect(undo(owner.controller)).toBe(true);
			await settlePaper(s);
			const fresh = session(v);
			await fresh.pdfStore.ensureLoaded(id);
			expect.soft([s.links.links(id), fileLinks(v, s, id), fresh.links.links(id), owner.controller.history.depth.undone])
				.toEqual([prior, prior, [{ ...original, strokeIds: ids(pieces) }], 1]);
			expect(undo(pane.controller)).toBe(true);
			await settlePaper(s);
			const again = session(v);
			await again.pdfStore.ensureLoaded(id);
			expect.soft(again.links.links(id)).toEqual([original]);
			expect.soft(ids(again.pdfStore.strokes(id))).toEqual(["X"]);
		});
	}
}

for (const adopt of [true, false]) for (const day of ["refused", "one step", "two steps"]) {
	const drew = day === "refused", road = adopt ? "adoption" : "reload";
	eraseCase(drew ? "a refused delete undo leaves the saved group intact after " + road :
		`undo brings the linked stroke that is nowhere back after ${road}, the other one stays once: both deleted in ${day}`, 14, async () => {
		const x = line("X", 80, 100, 160), y = line("Y", 80, 180, 160);
		const v = vault(), seed = await reopenPaper(v);
		for (const st of [x, y]) seed.s.pdfStore.commit(seed.id, st);
		const first = await linkStrokes(seed.s, seed.pane, [x]);
		await settlePaper(seed.s);
		const path = seed.s.store.path(seed.id), remote = vault();
		remote.adapter.externalWrite(path, v.adapter.files.get(path)!);
		seed.pane.controller.unmount();
		const { s, pane, id } = await reopenPaper(v);
		for (const taken of day === "two steps" ? [[x], [y]] : [[x, y]]) {
			select(pane, taken);
			expect(pane.controller.deleteSelection()).toBe(true);
		}
		await settlePaper(s);
		const peer = await reopenPaper(remote);
		select(peer.pane, [x]);
		expect(peer.pane.controller.deleteSelection()).toBe(true);
		if (drew) peer.s.pdfStore.commit(peer.id, line("Z", 80, 260, 160));
		await settlePaper(peer.s);
		const bytes = remote.adapter.files.get(path)!;
		v.adapter.externalWrite(path, bytes);
		if (adopt) expect((await s.pdfStore.adoptExternal(id, () => true)).outcome).toBe("adopted");
		else expect(await s.pdfStore.reloadExternal(id)).toBe(true);
		expect(s.links.links(id)).toEqual([first]);
		const there = drew ? ["Y", "Z"] : ["Y"];
		expect(ids(s.pdfStore.strokes(id))).toEqual(there);
		if (!drew) {
			const both = async () => {
				await settlePaper(s);
				const again = session(v);
				await again.pdfStore.ensureLoaded(id);
				expect.soft([ids(s.pdfStore.strokes(id)), ids(again.pdfStore.strokes(id))]).toEqual([["X", "Y"], ["X", "Y"]]);
				expect.soft([s.links.links(id), again.links.links(id)]).toEqual([[first], [first]]);
			};
			if (day === "two steps") {
				expect(undo(pane.controller)).toBe(true);
				expect(ids(s.pdfStore.strokes(id)), "undo of the delete of Y, which is there").toEqual(there);
			}
			expect(undo(pane.controller)).toBe(true);
			expect(pane.controller.history.depth).toEqual({ done: 0, undone: 1 });
			await both();
			expect(redo(pane.controller)).toBe(true);
			expect(ids(s.pdfStore.strokes(id))).toEqual(there);
			expect(undo(pane.controller)).toBe(true);
			await both();
			expect(s.links.links(id).map(link => link.target.path)).toEqual([first.target.path]);
			expect(await s.pdfStore.reloadExternal(id)).toBe(false);
			await both();
			remote.adapter.externalWrite(path, v.adapter.files.get(path)!);
			expect(await peer.s.pdfStore.reloadExternal(id)).toBe(true);
			peer.s.pdfStore.save(id);
			await settlePaper(peer.s);
			v.adapter.externalWrite(path, remote.adapter.files.get(path)!);
			if (adopt) expect((await s.pdfStore.adoptExternal(id, () => true)).changed).toBe(false);
			else expect(await s.pdfStore.reloadExternal(id)).toBe(false);
			await both();
			return;
		}
		const writes = v.adapter.writeAttempts;
		const schedule = vi.spyOn(s.store, "schedule");
		expect(undo(pane.controller)).toBe(true);
		expect(pane.controller.history.depth).toEqual({ done: 0, undone: 0 });
		expect.soft(s.links.links(id)).toEqual([first]);
		await settlePaper(s);
		await settlePaper(s);
		await s.pdfStore.reloadExternal(id);
		await settlePaper(s);
		expect.soft(schedule).not.toHaveBeenCalled();
		expect.soft(v.adapter.writeAttempts).toBe(writes);
		expect.soft(v.adapter.files.get(path)).toBe(bytes);
		const fresh = session(v);
		await fresh.pdfStore.ensureLoaded(id);
		expect(ids(fresh.pdfStore.strokes(id))).toEqual(there);
		expect(fresh.links.links(id)).toEqual([]);
	});
}

async function pendingPaperRead(h: ReplayPanes, during: () => void) {
	const { v, s, id } = h;
	let start!: () => void, finish!: () => void;
	const started = new Promise<void>(resolve => { start = resolve; });
	v.adapter.readGate = new Promise<void>(resolve => { finish = resolve; });
	const read = v.adapter.read.bind(v.adapter);
	const calls = vi.spyOn(v.adapter, "read").mockImplementation(async path => {
		const data = read(path);
		if (path === s.store.path(id)) start();
		return data;
	});
	const reading = s.pdfStore.reloadExternal(id);
	try {
		await started;
		expect(s.pdfStore.inkReady(id)).toBe(false);
		during();
	} finally {
		v.adapter.readGate = null;
		finish();
		await reading;
		calls.mockRestore();
	}
}

eraseCase("closing the only pane that can restore a linked piece during a read retires the link once", 14, async () => {
	const x = line("S", 80, 100, 160), h = await erasePanes([x]);
	const { pane, peer, s, id, v } = h;
	eraseAt(pane, 320, 200, false);
	const piece = h.live()[0]!;
	const first = await linkStrokes(s, peer, [piece], "Note2.md");
	expect(undo(pane.controller)).toBe(true);
	await h.check("absent piece", [x], [first]);
	const writes = v.adapter.writeAttempts;
	await pendingPaperRead(h, () => {
		s.leaves.splice(s.leaves.indexOf(pane.leaf), 1);
		s.plugin.syncPdfControllers();
		expect(s.plugin.pdfInk.has(pane.root)).toBe(false);
		expect(s.plugin.pdfInk.has(peer.root)).toBe(true);
		expect(v.adapter.writeAttempts).toBe(writes);
	});
	await h.check("after read", [x]);
	expect.soft(v.adapter.writeAttempts).toBe(writes + 1);
	drawAcross(peer, 540);
	const added = h.live()[1]!;
	await h.check("next save", [x, added]);
	await s.pdfStore.reloadExternal(id);
	await h.check("second read", [x, added]);
	expect.soft(v.adapter.writeAttempts).toBe(writes + 2);
});

eraseCase("undo puts overlapping tags back beside their surviving neighbour", 14, async () => {
	const u = line("U", 80, 260), a = line("A", 90, 100, 80);
	const diagonal = (id: string, down: boolean) => {
		const points = a.points.map((p, i) => ({ ...p, y: down ? 100 + i : 180 - i }));
		return { ...a, id, points, bbox: computeBBox(points, 4) };
	};
	const left = diagonal("A", true), right = diagonal("B", false);
	const { pane, peer, s, id, check } = await erasePanes([u, left, right]);
	const link = async (down: boolean, path: string) => {
		pane.controller.clearSelection();
		setTipMode("lasso");
		const loop = [[80, 100], [90, 90], [180, 180], [170, 190], [80, 100]] as const;
		contact(pane.controller, loop.map(([x, y]) => [x * SCALE, (down ? y : 280 - y) * SCALE] as const));
		expect(pane.controller.selected).toEqual([down ? "A" : "B"]);
		expect(await pick(pane, path)).toBe("linked");
		pane.controller.clearSelection();
		return s.links.links(id).at(-1)!;
	};
	await linkStrokes(s, peer, [u], "Note3.md");
	const first = await link(true, "Note.md"), second = await link(false, "Note2.md");
	const positions = [first, second].map(group => tagAt(pane.controller, group.id));
	expect(await link(true, "Note3.md")).not.toHaveProperty("id", first.id);
	const moved = await linkStrokes(s, peer, [u], "Note2.md");
	expect(undo(pane.controller)).toBe(true);
	await check("restored", [u, left, right], [first, second, moved]);
	expect.soft([first, second].map(group => tagAt(pane.controller, group.id))).toEqual(positions);
});

async function refusedReplay(h: ReplayPanes, forward: boolean, links: PdfLink[] = []) {
	const { v, s, pane, id } = h;
	const all = h.live();
	const bytes = await h.check("before press", all, links);
	const writes = v.adapter.writeAttempts;
	const schedule = vi.spyOn(s.store, "schedule");
	expect((forward ? redo : undo)(pane.controller)).toBe(true);
	expect.soft(pane.controller.history.depth).toEqual({ done: 0, undone: 0 });
	await settlePaper(s);
	await settlePaper(s);
	expect.soft(await h.check("refused step", all, links)).toBe(bytes);
	expect.soft(schedule).not.toHaveBeenCalled();
	expect.soft(v.adapter.writeAttempts).toBe(writes);
}

for (const method of ["reload", "adopt", "revision"]) {
	for (const action of ["erase", "delete", "draw"]) {
		eraseCase("returning ink stays gone beside new pieces after " + method + " and " + action, 14, async () => {
			const x = line("X", 80, 100, 160);
			const h = await erasePanes(action === "draw" ? [] : [x]);
			const { pane, id, s, v } = h;
			if (action === "draw") {
				expect(pane.controller.emit({ type: "add", path: id, strokes: [x] })).toBe(true);
				await h.check("draw", [x]);
				expect(undo(pane.controller)).toBe(true);
			} else if (action === "delete") {
				select(pane, [x]);
				expect(pane.controller.deleteSelection()).toBe(true);
			} else eraseAt(pane, 320, 200, true);
			await h.check("removed", []);
			const pieces = [line("P", 80, 100, 60), line("Q", 180, 100, 60)];
			const links = [{ id: "new", page: 1, strokeIds: ids(pieces), target: { path: "Note.md" } }];
			if (method === "revision") {
				const page = paper(id, pieces, links);
				v.adapter.externalWrite(s.store.path(id), paperBytes(page, links));
				expect(s.pdfStore.restoreRevision(id, page)).toBe(true);
			} else await readInk(h, pieces, method === "adopt", links);
			await refusedReplay(h, action === "draw", links);
		});
	}
}

for (const adopt of [false, true]) {
	for (const source of ["prior", "other page", "peer", "duplicate", "own", "late"]) {
		eraseCase("returning ink checks the page after " + source + (adopt ? " adoption" : " reload"), 14, async () => {
			const x = line("X", 80, 100, 160), y = line("Y", 80, 180, 160);
			const h = await erasePanes([x, y]);
			const { pane, peer, id, s } = h;
			const more = { ...line("new", 80, 220), page: source === "other page" ? 2 : 1 };
			if (source === "prior") await readInk(h, [x, y, more], adopt);
			eraseAt(pane, 320, 200, true);
			if (source === "peer") drawAcross(peer, 540);
			const after = h.live();
			if (source === "duplicate") after.push(x);
			if (source === "other page" || source === "late") after.push(more);
			await settlePaper(s);
			if (adopt) {
				const extra = { ...line("elsewhere", 80, 250), page: 3 };
				after.push(extra);
				await readInk(h, after, true);
			} else {
				h.v.adapter.externalWrite(s.store.path(id), paperBytes(paper(id, after), []));
				await s.pdfStore.reloadExternal(id);
			}
			if (source === "duplicate" || source === "late") await refusedReplay(h, false);
			else {
				expect(undo(pane.controller)).toBe(true);
				await h.check("safe return", [x, ...after]);
			}
		});
	}
}

for (const change of ["erase", "split", "insert"]) {
	eraseCase("unsnapping a line keeps it below the crossing stroke after " + change, 14, async () => {
		const low = line("low", 80, 100, 160), other = line("other", 80, 135);
		const free = line("free", 80, 180, 150), shape = line("shape", 80, 180, 155);
		const top = column("top", 140, 160, 60);
		const h = await erasePanes([low, other]);
		const { pane, peer, id } = h;
		pane.controller.landShape(id, free, shape);
		expect(peer.controller.emit({ type: "add", path: id, strokes: [top] })).toBe(true);
		if (change === "insert") await readInk(h, [line("base", 20, 30), low, other, shape, top], true);
		else eraseAt(peer, 320, 200, change === "erase");
		const before = h.live();
		expect(before.at(-2)?.id).toBe("shape");
		expect(undo(pane.controller)).toBe(true);
		await h.check("unsnap", [...before.slice(0, -2), free, top]);
		expect(redo(pane.controller)).toBe(true);
		await h.check("snap", before);
	});
}

for (const forward of [false, true]) {
	eraseCase("a trim leaves a new field on a saved stroke through " + (forward ? "redo" : "undo"), 14, async () => {
		const x = line("X", 80, 100, 160), h = await erasePanes([x]);
		const { pane, s, id, v } = h;
		eraseAt(pane, 320, 200, false);
		if (forward) expect(undo(pane.controller)).toBe(true);
		await settlePaper(s);
		const path = s.store.path(id), incoming = paper(id, h.live());
		const key = incoming.strokes[0]!.id;
		incoming.unknownByObject[key] = { penDetail: [4, 6] };
		const bytes = serializePage(incoming);
		v.adapter.externalWrite(path, bytes);
		await readSavedPositions(h);
		expect(s.pdfStore.carrySource(id)?.unknownByObject[key]).toEqual({ penDetail: [4, 6] });
		const schedule = vi.spyOn(s.store, "schedule");
		expect((forward ? redo : undo)(pane.controller)).toBe(true);
		await settlePaper(s);
		expect.soft(schedule).not.toHaveBeenCalled();
		expect.soft(pane.controller.history.depth).toEqual({ done: 0, undone: 0 });
		expect.soft(v.adapter.files.get(path)).toBe(bytes);
		const after = await reopenPaper(v);
		expect.soft(after.s.pdfStore.carrySource(id)?.unknownByObject[key]).toEqual({ penDetail: [4, 6] });
	});
}

for (const forward of [false, true]) {
	eraseCase("a movement smaller than one saved unit still protects a trim before " + (forward ? "redo" : "undo"), 14, async () => {
		const x = line("X", 80, 100, 160);
		const h = await erasePanes([x]);
		eraseAt(h.pane, 320, 200, false);
		if (forward) expect(undo(h.pane.controller)).toBe(true);
		const first = h.live()[0]!;
		expect(h.peer.controller.emit({ type: "move", path: h.id, strokeIds: [first.id], dx: 0.001, dy: 0 })).toBe(true);
		await settlePaper(h.s);
		const before = h.live();
		expect(before[0]!.points[0]!.x).toBe(first.points[0]!.x + 0.001);
		await refusedReplay(h, forward);
		expect(h.live()).toEqual(before);
	});
}

for (const tool of ["lasso", "space"] as const) {
	for (const ending of ["lift", "last frame refused", "record interrupted"]) {
		eraseCase("separate live movements with " + tool + " and " + ending, 14, async () => {
			const h = await erasePanes([line("A", 10.01, 100.01, 40)]);
			const { pane, drag } = h, c = pane.controller;
			const gate = vi.spyOn(c, "syntheticSources");
			const before = h.live();
			gate.mockReturnValueOnce(true);
			expect(c.emit({ type: "move", path: h.id, strokeIds: ["A"], dx: 2, dy: 3 })).toBe(false);
			expect(h.live()).toEqual(before);
			const positions = [before];
			const targets = new Set();
			for (let n = ending === "record interrupted" ? -1 : 0; n < 2; n++) {
				const start = h.live()[0]!;
				if (tool === "lasso") select(pane, [start]);
				else setTipMode("space");
				const x = start.points[20]!.x * SCALE;
				const y = start.points[20]!.y * SCALE - (tool === "space" ? 40 : 0);
				drag.penDown(at(x, y), penEv(TIP));
				const frame = (d: number) => {
					drag.penRaw([at(x + (tool === "space" ? 0 : d), y + d)], penEv(TIP));
					c.flushEditFrame(false);
				};
				frame(5.171);
				const target = c.editTarget;
				expect(target?.path).toBe(h.id);
				expect(targets.has(target)).toBe(false);
				targets.add(target);
				const first = h.live();
				expect(first).not.toEqual([start]);
				frame(13.219);
				const landed = h.live();
				expect(landed).not.toEqual(first);
				expect(c.editTarget).toBe(target);
				if (ending === "last frame refused") {
					drag.penRaw([at(x, y + 15)], penEv(TIP));
					gate.mockReturnValueOnce(true);
					c.flushEditFrame(false);
					expect(h.live()).toEqual(landed);
				}
				if (n < 0) gate.mockReturnValue(true);
				drag.penUp(penEv(TIP));
				gate.mockReturnValue(false);
				expect(c.editTarget).toBeNull();
				expect(c.history.depth).toEqual({ done: n + 1, undone: 0 });
				positions[n + 1] = landed;
			}
			await settlePaper(h.s);
			await readSavedPositions(h);
			for (const [press, n] of [[undo, 1], [undo, 0], [redo, 1], [redo, 2]] as const) {
				expect.soft(press(c)).toBe(true);
				expect.soft(c.history.depth).toEqual({ done: n, undone: 2 - n });
				expect.soft(h.live()[0]!.points).toEqual(positions[n]![0]!.points);
				expect.soft(h.live()[0]!.bbox).toEqual(positions[n]![0]!.bbox);
				await h.check("gesture endpoint " + n, positions[n]!);
			}
		});
	}
}

for (const x of [0.01, 10]) for (const read of [false, true]) {
	eraseCase("two small moves return to the recorded endpoint " + x + (read ? " with reload" : " without reload"), 14, async () => {
		const a = line("A", x, 100, 40);
		const h = await erasePanes([a]);
		const c = h.pane.controller;
		const positions = [h.live()];
		for (let i = 0; i < 2; i++) {
			expect(c.emit({ type: "move", path: h.id, strokeIds: ["A"], dx: 1.003, dy: 0 })).toBe(true);
			positions.push(h.live());
		}
		await settlePaper(h.s);
		if (read) await readSavedPositions(h);
		for (const [press, n] of [[undo, 1], [undo, 0], [redo, 1], [redo, 2]] as const) {
			expect.soft(press(c)).toBe(true);
			expect.soft(c.history.depth).toEqual({ done: n, undone: 2 - n });
			expect.soft(h.live()[0]!.points).toEqual(positions[n]![0]!.points);
			expect.soft(h.live()[0]!.bbox).toEqual(positions[n]![0]!.bbox);
			await h.check("small position " + n, positions[n]!);
		}
	});
}

async function readSavedPositions(h: ReplayPanes) {
	const { s, id } = h;
	const first = h.live()[0];
	const generation = s.pdfStore.generation(id);
	await s.pdfStore.reloadExternal(id);
	expect(s.pdfStore.inkReady(id)).toBe(true);
	expect(s.pdfStore.generation(id)).toBeGreaterThan(generation!);
	expect(h.live()[0]).not.toBe(first);
}

for (const forward of [false, true]) {
	for (const edit of ["move", "recolour", "split", "remove", "unchanged", "own reload"]) {
		eraseCase("a saved peer edit survives " + (forward ? "redo of a trim, " : "undo of a trim, ") + edit, 14, async () => {
			const low = line("low", 80, 60), x = line("X", 80, 100, 160), top = line("top", 100, 160);
			const h = await erasePanes([low, x, top]);
			const { pane, peer, s, id } = h;
			const link = { id: "group", page: 1, strokeIds: [x.id], target: { path: "Note.md" } };
			expect(s.pdfStore.putLinks(id, [link])).toBe(true);
			eraseAt(pane, 320, 200, false);
			const cut = h.live(), pieces = cut.slice(1, -1);
			expect(pieces).toHaveLength(2);
			expect(s.links.links(id)[0]!.strokeIds).toEqual(["X", ...ids(pieces)]);
			if (forward) expect(undo(pane.controller)).toBe(true);
			const original = h.live(), st = original[1]!;
			expect(st.id).toBe(forward ? "X" : pieces[0]!.id);
			if (edit === "move") expect(peer.controller.emit({ type: "move", path: id, strokeIds: [st.id], dx: 17, dy: 3 })).toBe(true);
			if (edit === "recolour") expect(peer.controller.emit({ type: "recolour", path: id, strokeIds: [st.id], before: [st.color], after: ["#4488ee"] })).toBe(true);
			if (edit === "split" || edit === "remove") eraseAt(peer, 220, 200, edit === "remove");
			await settlePaper(s);
			if (edit === "own reload") await readSavedPositions(h);
			const live = h.live(), links = [...s.links.links(id)];
			const press = forward ? redo : undo;
			const opposite = forward ? undo : redo;
			if (edit === "unchanged" || edit === "own reload") {
				expect(press(pane.controller)).toBe(true);
				expect(pane.controller.history.depth).toEqual({ done: Number(forward), undone: Number(!forward) });
				await h.check("clean trim", forward ? cut : [low, x, top], [...s.links.links(id)]);
				expect(opposite(pane.controller)).toBe(true);
				await h.check("reverse clean trim", original, [...s.links.links(id)]);
				return;
			}
			if (edit === "move") expect(live[1]!.points[0]!.x).toBe(st.points[0]!.x + 17);
			if (edit === "recolour") expect(live[1]!.color).toBe("#4488ee");
			if (edit === "remove" || edit === "split") expect(ids(live)).not.toContain(st.id);
			const peerDepth = peer.controller.history.depth;
			expect(peerDepth.done).toBe(1);
			const bytes = await h.check("peer saved", live, links);
			await refusedReplay(h, forward, links);
			expect.soft(opposite(pane.controller)).toBe(false);
			expect.soft(peer.controller.history.depth).toEqual(peerDepth);
			expect.soft(await h.check("after opposite", live, links)).toBe(bytes);
		});
	}
}

for (const action of ["move", "trim"]) {
	for (const forward of [false, true]) {
		for (const edit of ["unchanged", "reload", "reload twice", "peer", "peer then reload", "failed read then peer", "replacement"]) {
			eraseCase("rounded endpoint " + action + (forward ? " redo " : " undo ") + edit, 14, async () => {
				const part = 1 / 256;
				const y = action === "trim" && !forward ? 100 + part : 100;
				const x = line("X", (action === "trim" ? 80 : 10) + (forward ? part : 0), y, 160);
				const h = await erasePanes([x]);
				const { pane, peer, s, id } = h;
				const c = pane.controller;
				const link = { id: "group", page: 1, strokeIds: ["X"], target: { path: "Note.md" } };
				expect(s.pdfStore.putLinks(id, [link])).toBe(true);
				if (action === "trim") eraseAt(pane, 320, y * 2, false);
				else expect(c.emit({ type: "move", path: id, strokeIds: ["X"], dx: forward ? 1 : 1 + part, dy: 0 })).toBe(true);
				const changed = h.live();
				expect(changed).toHaveLength(action === "trim" ? 2 : 1);
				if (forward) expect(undo(c)).toBe(true);
				const source = h.live()[0]!, axis = y === 100 ? "x" : "y";
				const rounded = (action === "trim" ? (forward ? 80 : 100) : (forward ? 10 : 11));
				expect(source.points[0]![axis]).toBe(rounded + part);
				const links = [...s.links.links(id)];
				const bytes = await h.check("fractional member", h.live(), links);
				if (edit === "failed read then peer") {
					vi.spyOn(s.store, "load").mockResolvedValueOnce(null);
					expect(await s.pdfStore.reloadExternal(id)).toBe(false);
					expect(h.live()[0]).toBe(source);
				}
				if (edit.includes("peer")) {
					expect(peer.controller.emit({ type: "move", path: id, strokeIds: [source.id],
						dx: axis === "x" ? -part : 0, dy: axis === "y" ? -part : 0 })).toBe(true);
					expect(peer.controller.history.depth).toEqual({ done: 1, undone: 0 });
					await settlePaper(s);
				}
				if (edit === "replacement") {
					const cold = session(h.v);
					await cold.pdfStore.ensureLoaded(id);
					s.pdfStore.replaceAll(id, cold.pdfStore.strokes(id));
					await settlePaper(s);
				}
				if (edit.includes("reload")) await readSavedPositions(h);
				if (edit === "reload twice") await readSavedPositions(h);
				expect(h.live()[0]!.points[0]![axis]).toBe(edit === "unchanged" ? rounded + part : rounded);
				expect(c.history.depth).toEqual({ done: Number(!forward), undone: Number(forward) });
				const visible = action === "trim" && !forward && edit.includes("reload")
					? [{ ...link, strokeIds: ids(changed) }] : links;
				expect(s.links.links(id)).toEqual(visible);
				expect(h.v.adapter.files.get(s.store.path(id))).toBe(bytes);
				if (edit === "unchanged" || edit.startsWith("reload")) {
					expect((forward ? redo : undo)(c)).toBe(true);
					expect(c.history.depth).toEqual({ done: Number(forward), undone: Number(!forward) });
					await h.check("replayed", forward ? changed : [x], [...s.links.links(id)]);
					return;
				}
				const depth = peer.controller.history.depth;
				const before = h.live(), writes = h.v.adapter.writeAttempts;
				const scheduled = vi.spyOn(s.store, "schedule");
				expect((forward ? redo : undo)(c)).toBe(true);
				expect.soft(c.history.depth).toEqual({ done: 0, undone: 0 });
				await settlePaper(s);
				expect.soft(h.live()).toEqual(before);
				expect.soft(s.links.links(id)).toEqual(visible);
				expect.soft(scheduled).not.toHaveBeenCalled();
				expect.soft(h.v.adapter.writeAttempts).toBe(writes);
				expect.soft(h.v.adapter.files.get(s.store.path(id))).toBe(bytes);
				const cold = session(h.v);
				await cold.pdfStore.ensureLoaded(id);
				expect.soft(cold.pdfStore.links(id)).toEqual([{ ...link, strokeIds: ids(before) }]);
				expect.soft(cold.pdfStore.strokes(id)[0]!.points[0]![axis]).toBe(rounded);
				expect(peer.controller.history.depth).toEqual(depth);
			});
		}
	}
}

for (const action of ["move", "trim"]) {
	for (const forward of [false, true]) {
		for (const edit of ["reload", "reload twice", "replace", "peer", "failed read"]) {
			eraseCase("reversed colour after rounded " + action + (forward ? " redo " : " undo ") + edit, 14, async () => {
				const part = 1 / 256, trim = action === "trim";
				const y = trim && !forward ? 100 + part : 100;
				const x = line("X", (trim ? 80 : 10) + (forward ? part : 0), y, 160);
				const h = await erasePanes([x]);
				const { pane, peer, id, s } = h, c = pane.controller;
				const prior = line("earlier", 30, 160);
				expect(c.emit({ type: "add", path: id, strokes: [prior] })).toBe(true);
				const link = { id: "group", page: 1, strokeIds: ["X"], target: { path: "Note.md" } };
				expect(s.pdfStore.putLinks(id, [link])).toBe(true);
				const blue = "#4488ee";
				if (forward) expect(c.recolourInk(["X"], "pen", blue)).toBe(true);
				const original = h.live();
				if (trim) eraseAt(pane, 320, y * 2, false);
				else expect(c.emit({ type: "move", path: id, strokeIds: ["X"], dx: forward ? 1 : 1 + part, dy: 0 })).toBe(true);
				const changed = h.live();
				expect(changed).toHaveLength(trim ? 3 : 2);
				if (forward) expect(undo(c)).toBe(true);
				const axis = y === 100 ? "x" : "y";
				const raw = h.live()[0]!, rounded = trim ? (forward ? 80 : 100) : (forward ? 10 : 11);
				expect(raw.points[0]![axis]).toBe(rounded + part);
				await h.check("before colour", h.live(), [...s.links.links(id)]);
				if (edit === "failed read") {
					vi.spyOn(s.store, "load").mockResolvedValueOnce(null);
					expect(await s.pdfStore.reloadExternal(id)).toBe(false);
					expect(h.live()[0]).toBe(raw);
				} else {
					await readSavedPositions(h);
					if (edit === "reload twice") await readSavedPositions(h);
					expect(h.live()[0]!.points[0]![axis]).toBe(rounded);
				}
				if (forward) expect(undo(c)).toBe(true);
				else expect(c.recolourInk([raw.id], "pen", blue)).toBe(true);
				const painted = h.live()[0]!;
				expect(painted.id).toBe(raw.id);
				expect(painted.color).toBe(forward ? x.color : blue);
				if (edit === "replace") {
					s.pdfStore.replaceAll(id, [{ ...painted }, ...h.live().slice(1)]);
					expect(h.live()[0]).not.toBe(painted);
				}
				if (edit === "peer" || edit === "failed read") {
					const delta = edit === "peer" ? part / 2 : -part;
					expect(peer.controller.emit({ type: "move", path: id, strokeIds: [raw.id],
						dx: axis === "x" ? delta : 0, dy: axis === "y" ? delta : 0 })).toBe(true);
				}
				const press = forward ? redo : undo, opposite = forward ? undo : redo;
				expect(press(c)).toBe(true);
				const current = h.live(), depth = peer.controller.history.depth;
				expect(current[0]!.color).toBe(raw.color);
				expect(current[0]!.points[0]![axis]).toBe(rounded + (edit === "peer" ? part / 2 : 0));
				expect(current.at(-1)!.id).toBe(prior.id);
				expect(c.history.depth).toEqual({ done: 2, undone: 1 });
				const links = () => [...s.links.links(id)];
				const bytes = await h.check("colour reversed", current, links());
				const schedule = vi.spyOn(s.store, "schedule");
				expect(press(c)).toBe(true);
				const valid = edit.startsWith("reload");
				const target = valid ? (forward ? changed : original) : current;
				expect.soft(c.history.depth).toEqual(forward ? { done: valid ? 3 : 2, undone: 0 } : { done: 1, undone: valid ? 2 : 1 });
				expect.soft(h.live().map(st => [st.id, st.points[0]![axis], st.color]))
					.toEqual(target.map(st => [st.id, st.points[0]![axis], st.color]));
				expect.soft(links()).toEqual([{ ...link, strokeIds: expect.arrayContaining(ids(target.slice(0, -1))) }]);
				const landed = await h.check("geometry decision", target, links());
				expect.soft(landed).toBe(serializePage(paper(id, target, links())));
				if (valid) {
					if (!forward) {
						expect(undo(c)).toBe(true);
						expect(ids(h.live())).toEqual(["X"]);
						expect(redo(c)).toBe(true);
						expect(ids(h.live())).toEqual(["X", prior.id]);
					}
					expect.soft(opposite(c)).toBe(true);
					expect.soft(c.history.depth).toEqual({ done: 2, undone: 1 });
					await h.check("opposite geometry", forward ? original : changed, links());
				} else {
					expect.soft(schedule).not.toHaveBeenCalled();
					expect.soft(landed).toBe(bytes);
					expect.soft(h.live()[0]).toBe(current[0]);
				}
				expect(peer.controller.history.depth).toEqual(depth);
				const next = line("next", 40, 190), before = h.live();
				expect(c.emit({ type: "add", path: id, strokes: [next] })).toBe(true);
				expect(redo(c)).toBe(false);
				const saved = await h.check("next edit", [...before, next], links());
				expect.soft(saved).toBe(serializePage(paper(id, [...before, next], links())));
			});
		}
	}
}

for (const offset of [1.003, 1]) {
	for (const reading of ["once", "each press", "peer before undo", "peer before redo"]) {
		eraseCase("two moves keep their endpoints and history after reload " + offset + " " + reading, 14, async () => {
			const a = line("A", 10, 100, 40), b = line("B", 20, 160, 40);
			const h = await erasePanes([a, b]);
			const { pane, peer, id, s } = h;
			const c = pane.controller;
			const link = { id: "target", page: 1, strokeIds: ["A", "B"], target: { path: "Note.md" } };
			expect(s.pdfStore.putLinks(id, [link])).toBe(true);
			for (let i = 0; i < 2; i++) expect(c.emit({ type: "move", path: id, strokeIds: ["A", "B"], dx: offset, dy: 0 })).toBe(true);
			await settlePaper(s);
			await readSavedPositions(h);
			const expected = (n: number) => [line("A", 10 + n * offset, 100, 40), line("B", 20 + n * offset, 160, 40)];
			expect(h.live()[0]!.points[0]!.x).toBe(offset === 1 ? 12 : 12.01);
			expect(c.history.depth).toEqual({ done: 2, undone: 0 });
			for (const [press, n] of [[undo, 1], [undo, 0], [redo, 1], [redo, 2]] as const) {
				const forward = press === redo;
				if (reading === (forward ? "peer before redo" : "peer before undo")) {
					expect(peer.controller.emit({ type: "move", path: id, strokeIds: ["B"], dx: 0.001, dy: 0 })).toBe(true);
					const current = h.live(), bytes = await h.check("peer shifted B", current, [link]);
					const schedule = vi.spyOn(s.store, "schedule");
					expect(press(c)).toBe(true);
					expect.soft(c.history.depth).toEqual({ done: forward ? 0 : 1, undone: forward ? 1 : 0 });
					expect.soft(h.live()).toEqual(current);
					expect.soft(await h.check("peer move kept", current, [link])).toBe(bytes);
					expect.soft(schedule).not.toHaveBeenCalled();
					return;
				}
				expect.soft(press(c)).toBe(true);
				expect.soft(c.history.depth).toEqual({ done: n, undone: 2 - n });
				await h.check((forward ? "redo " : "undo ") + n, expected(n), [link]);
				if (reading === "each press") await readSavedPositions(h);
			}
		});
	}
}

for (const action of ["move", "split", "erase", "read", "own"]) {
	for (const forward of [false, true]) {
		eraseCase("moving two strokes together keeps their positions after " + action + (forward ? " before redo" : " before undo"), 14, async () => {
			const a = line("A", 80, 100, 160), b = line("B", 80, 180, 160);
			const h = await erasePanes([a, b]);
			const { pane, peer, id, s } = h;
			expect(pane.controller.emit({ type: "move", path: id, strokeIds: ["A", "B"], dx: 10.003, dy: 0 })).toBe(true);
			const moved = h.live();
			if (forward) expect(undo(pane.controller)).toBe(true);
			await settlePaper(s);
			if (action === "own") {
				await s.pdfStore.reloadExternal(id);
				expect((forward ? redo : undo)(pane.controller)).toBe(true);
				await h.check("restored", forward ? moved : [a, b]);
				return;
			}
			if (action === "move") expect(peer.controller.emit({ type: "move", path: id, strokeIds: ["A"], dx: 20, dy: 0 })).toBe(true);
			else if (action === "read") await readInk(h, [line("A", 120, 100, 160), h.live()[1]!], true);
			else eraseAt(peer, 320, 200, action === "erase");
			await refusedReplay(h, forward);
		});
	}
}

for (const type of ["draw", "link", "damaged"]) {
	for (const forward of [false, true]) {
		eraseCase("a waiting " + type + " read keeps the selection and " + (forward ? "redo" : "undo"), 14, async () => {
			const a = line("A", 80, 100, 160), b = line("B", 80, 180, 160);
			const h = await erasePanes(type === "link" ? [a, b] : [b]);
			const { v, s, pane, id } = h;
			const c = pane.controller;
			const links = type === "link" ? [await linkStrokes(s, pane, [a])] : [];
			if (!links.length) expect(c.emit({ type: "add", path: id, strokes: [a] })).toBe(true);
			if (forward) expect(undo(c)).toBe(true);
			await settlePaper(s);
			const path = s.store.path(id), bytes = v.adapter.files.get(path)!;
			const writes = v.adapter.writeAttempts;
			c.clearSelection();
			select(pane, [b]);
			const depth = c.history.depth;
			const press = () => (forward ? redo : undo)(c);
			const during = () => {
				expect.soft(press()).toBe(false);
				expect.soft(c.history.depth).toEqual(depth);
				expect.soft(c.selected).toEqual(["B"]);
			};
			if (type === "damaged") {
				v.adapter.externalWrite(path, "{");
				await s.pdfStore.reloadExternal(id);
				expect(s.pdfStore.inkReady(id)).toBe(false);
				during();
				v.adapter.externalWrite(path, bytes);
				await s.pdfStore.reloadExternal(id);
			} else await pendingPaperRead(h, during);
			expect.soft(v.adapter.writeAttempts).toBe(writes);
			expect.soft(v.adapter.files.get(path)).toBe(bytes);
			expect(s.pdfStore.inkReady(id)).toBe(true);
			expect.soft(press()).toBe(true);
			await h.check("after read", type === "link" ? [a, b] : forward ? [b, a] : [b], forward ? links : []);
		});
	}
}

for (const state of ["absent", "empty", "winner", "opaque"]) {
	it("a busy pane bringing no new strokes respects the " + state + " link field", async () => {
		const v = vault(), s = session(v);
		const one = await openPane(s), two = await openPane(s), old = idOf(s, one);
		const a = line("a", 100, 100), b = line("b", 100, 170);
		for (const st of [a, b]) s.pdfStore.commit(old, st);
		await s.store.flush();
		setTipMode("lasso");
		pen(two.controller).penDown(at(500, 700), penEv(TIP));
		pen(two.controller).penRaw([at(540, 700)], penEv(TIP));
		mutate(v);
		await s.plugin.onPdfModified("Paper.pdf");
		const now = idOf(s, one);
		expect(now).not.toBe(old);
		expect(idOf(s, two)).toBe(old);
		await s.store.flush();
		const dest = s.store.path(now), win = group("win", b.id);
		const field = state === "winner" ? [win] : state === "opaque" ? { future: true } : [];
		if (state !== "absent") {
			const parsed = JSON.parse(v.adapter.files.get(dest)!);
			v.adapter.externalWrite(dest, JSON.stringify({ ...parsed, pdfLinks: field }));
			await s.pdfStore.reloadExternal(now);
		}
		const before = v.adapter.files.get(dest)!;
		expect(JSON.parse(before).pdfLinks).toEqual(state === "absent" ? undefined : field);
		pen(two.controller).penUp(penEv(TIP));
		const made = await linkStrokes(s, two, [a]);
		const queued = vi.spyOn(s.store, "schedule");
		await catchUp(s, two, now);
		await s.store.flush();
		await s.store.flush();
		const fresh = session(v);
		await fresh.pdfStore.ensureLoaded(now);
		const wanted = state === "absent" ? [made] : state === "winner" ? [win] : [];
		expect.soft(s.links.links(now)).toEqual(wanted);
		expect.soft(fresh.links.links(now)).toEqual(wanted);
		expect(ids(fresh.pdfStore.strokes(now))).toEqual(["a", "b"]);
		if (state !== "absent") {
			expect.soft(v.adapter.files.get(dest)).toBe(before);
			expect.soft(queued.mock.calls.filter(([id]) => id === now)).toHaveLength(0);
		}
	});
}

for (const state of ["absent", "empty", "winner", "missing", "wrong page", "opaque", "delivered"]) {
	it("a paired ink retry respects the " + state + " destination after restart", async () => {
		const v = vault(), s = session(v), key = "handwriting-pdf-owed-leaves";
		const old = line("old", 20, 20), fresh = line("fresh", 40, 40), other = line("other", 60, 60);
		const found = paper(paperId, [old, fresh, other], [group("late", "old", "fresh", "other")]);
		found.pdfPaths = ["Paper.pdf", "Other.pdf"];
		const win = group("win", "other");
		const middle = state === "missing" ? [] : [{ ...fresh, page: state === "wrong page" ? 2 : 1 }];
		const kept = paper(keptId, [old, ...middle, other]);
		const field = state === "empty" ? [] : state === "opaque" ? { future: true } : [win];
		const before = state === "absent" ? serializePage(kept) : paperBytes(kept, field);
		const path = s.store.path(keptId);
		v.adapter.externalWrite(path, before);
		v.adapter.externalWrite(s.store.path(paperId), serializePage(found));
		const ledger = JSON.stringify([{ id: paperId, from: keptId, path: "Paper.pdf", had: ["old", "fresh", "other"],
			delivered: ["fresh", "other"], ...(state === "delivered" ? { deliveredLinks: ["late"] } : {}) }]);
		v.local.set(key, ledger);
		const root = {} as HTMLElement;
		s.plugin.pdfIds.set(root, paperId);
		s.plugin.pdfIds.set({} as HTMLElement, keptId);
		for (const id of [paperId, keptId]) await s.pdfStore.ensureLoaded(id);
		s.plugin.attachPdfPendingDeletes();
		s.plugin.pdfIds.delete(root);
		await s.plugin.pairedInkLeaves(paperId, "Paper.pdf", keptId);
		await s.store.flush();
		await s.store.flush();
		const after = v.adapter.files.get(path)!;
		const again = session(v);
		await again.pdfStore.ensureLoaded(keptId);
		expect(JSON.parse(after).strokes).toEqual(JSON.parse(before).strokes);
		const pending = ["missing", "wrong page", "opaque"].includes(state);
		if (pending) expect.soft(v.local.get(key)).toBe(ledger);
		else expect.soft(v.local.has(key)).toBe(false);
		if (state === "winner" || state === "absent") {
			const late = state === "winner" ? [win, group("late", "fresh")] : [group("late", "fresh", "other")];
			expect.soft(fileLinks(v, s, keptId)).toEqual(late);
			expect.soft(again.links.links(keptId)).toEqual(late);
		} else {
			expect.soft(after).toBe(before);
			expect.soft(again.links.links(keptId)).toEqual(state === "empty" || state === "opaque" ? [] : [win]);
		}
	});
}

for (const surviving of [true, false]) {
	eraseCase("switching the last pane reads newer ink on return with " + (surviving ? "a surviving member" : "no remaining member"), 14, async () => {
		const v = vault(), { s, pane, id } = await reopenPaper(v);
		const path = s.store.path(id), a = line("a", 100, 100), b = line("b", 100, 160);
		const strokes = surviving ? [a, b] : [a];
		for (const st of strokes) s.pdfStore.commit(id, st);
		await linkStrokes(s, pane, strokes);
		eraseAt(pane, 210, 200, true);
		await settlePaper(s);
		expect(ids(s.pdfStore.strokes(id))).toEqual(surviving ? ["b"] : []);
		expect(fileLinks(v, s, id)).toHaveLength(1);
		const bytes = v.pdfs.get("Paper.pdf")!.slice();
		bytes[105] = 121;
		v.pdfs.set("Other.pdf", bytes);
		const change = async (path: string) => {
			pane.leaf.view.file = { path };
			s.plugin.syncPdfControllers();
			await Promise.all(s.resolutions);
			await settlePaper(s);
		};
		await change("Other.pdf");
		expect(idOf(s, pane)).not.toBe(id);
		expect(fileLinks(v, s, id)).toHaveLength(surviving ? 1 : 0);
		expect.soft(s.pdfStore.generation(id)).toBeNull();
		const remote = line("remote", 100, 220);
		v.adapter.externalWrite(path, serializePage(paper(id, [remote])));
		await change("Paper.pdf");
		expect(idOf(s, pane)).toBe(id);
		expect.soft(ids(s.pdfStore.strokes(id))).toEqual(["remote"]);
		const fresh = session(v);
		await fresh.pdfStore.ensureLoaded(id);
		expect(ids(fresh.pdfStore.strokes(id))).toEqual(["remote"]);
	});
}

for (const gone of ["2c", "2b"]) {
	eraseCase("mixed erase keeps interleaved page order after removing " + gone, 14, async () => {
		const second = (id: string) => ({ ...line(id, 90, 100), page: 2 });
		const whole = line("1whole", 158, 100, 4), part = line("1part", 80, 160, 160);
		const initial = [second("2a"), whole, second("2c"), second("2d"), part, second("2b")];
		const { pane, peer, drag, live, id, check } = await erasePanes(initial);
		setTipMode("eraser");
		setEraserWholeStrokes(false);
		drag.penDown(at(320, 200), penEv(TIP));
		drag.penRaw([at(320, 320)], penEv(TIP));
		drag.penUp(penEv(TIP));
		expect(live().filter(st => st.page === 1)).toHaveLength(2);
		expect(ids(live())).not.toContain(whole.id);
		const removed = initial.find(st => st.id === gone)!;
		expect(peer.controller.emit({ type: "remove", path: id, strokes: [removed], indices: [ids(live()).indexOf(gone)] })).toBe(true);
		expect(undo(pane.controller)).toBe(true);
		await check("mixed erase undone", initial.filter(st => st.id !== gone));
	});
}

eraseCase("opening and closing a second pane keeps the first pane’s right to restore its link", 14, async () => {
	const a = line("a", 80, 100, 160), h = await erasePanes([a]);
	const { pane, peer, s, check } = h;
	const link = await linkStrokes(s, peer, [a]);
	eraseAt(pane, 320, 200, true);
	await check("erased", [], [link]);
	const reader = await openPane(s);
	reader.controller.unmount();
	peer.controller.unmount();
	expect(undo(pane.controller)).toBe(true);
	await check("restored", [a], [link]);
});

it("a held pane keeps the selection and undo until its new file is ready", async () => {
	const v = vault(), s = session(v), first = await openPane(s), busy = await openPane(s);
	const id = idOf(s, first), x = line("X", 80, 100, 160);
	expect(busy.controller.emit({ type: "add", path: id, strokes: [x] })).toBe(true);
	await s.store.flush();
	setTipMode("lasso");
	pen(busy.controller).penDown(at(500, 700), penEv(TIP));
	pen(busy.controller).penRaw([at(540, 700)], penEv(TIP));
	mutate(v);
	await s.plugin.onPdfModified("Paper.pdf");
	const next = idOf(s, first);
	expect(next).not.toBe(id);
	expect(idOf(s, busy)).toBe(id);
	pen(busy.controller).penUp(penEv(TIP));
	select(busy, [x]);
	await s.store.flush();
	const writes = v.adapter.writeAttempts;
	expect(undo(busy.controller)).toBe(false);
	expect(busy.controller.history.depth).toEqual({ done: 1, undone: 0 });
	expect(busy.controller.selected).toEqual(["X"]);
	await s.store.flush();
	expect(v.adapter.writeAttempts).toBe(writes);
	await catchUp(s, busy, next);
	expect(busy.controller.history.depth).toEqual({ done: 0, undone: 0 });
	const fresh = session(v);
	await fresh.pdfStore.ensureLoaded(next);
	expect(ids(fresh.pdfStore.strokes(next))).toEqual(["X"]);
});

eraseCase("a missing stroke retires the whole removal and leaves the previous step usable", 14, async () => {
	const h = await erasePanes([]);
	const { pane, peer, id, check } = h;
	const a = line("a", 80, 100, 160), b = line("b", 80, 150), c = line("c", 80, 180);
	for (const strokes of [[c], [a, b]]) expect(pane.controller.emit({ type: "add", path: id, strokes })).toBe(true);
	eraseAt(peer, 320, 200, true);
	const before = await check("before refusal", [c, b]);
	const writes = h.v.adapter.writeAttempts;
	expect(undo(pane.controller)).toBe(true);
	expect(redo(pane.controller)).toBe(false);
	expect(await check("after refusal", [c, b])).toBe(before);
	expect(h.v.adapter.writeAttempts).toBe(writes);
	expect(undo(pane.controller)).toBe(true);
	await check("earlier step", [b]);
});

for (const adopt of [true, false]) {
	eraseCase("a relink after reading the two visible pieces survives both directions " + (adopt ? "by adoption" : "by reload"), 14, async () => {
		const x = line("X", 80, 100, 160), h = await erasePanes([x]);
		const { pane, s, id } = h;
		const first = await linkStrokes(s, pane, [x]);
		eraseAt(pane, 320, 200, false);
		const parts = h.live(), before = { ...first, strokeIds: ids(parts) };
		const page = { ...line("far", 80, 140), page: 2 };
		await readInk(h, [...parts, page], adopt, [before]);
		const next = await linkStrokes(s, pane, parts, "Note2.md");
		const changed = { ...line("far", 110, 140), page: 2 };
		await readInk(h, [...parts, changed], adopt, [next]);
		expect(undo(pane.controller)).toBe(true);
		await h.check("first destination", [...parts, changed], [before]);
		expect(undo(pane.controller)).toBe(true);
		await checkLinkedInk(h, [x, changed], [first]);
		expect(redo(pane.controller)).toBe(true);
		await checkLinkedInk(h, [...parts, changed], [before]);
		expect(redo(pane.controller)).toBe(true);
		await checkLinkedInk(h, [...parts, changed], [next]);
	});
}

it("an opaque PDF destination refuses decoded link changes without writing", async () => {
	const { v, s, path, bytes } = await loadedPaper({ future: ["a"] });
	const links = [group("incoming", "a")];
	expect(s.pdfStore.putLinks(paperId, links)).toBe(false);
	expect(s.pdfStore.setLinks(paperId, links)).toBe(false);
	expect(s.pdfStore.carryLinksInto(paperId, paper(keptId, [], links))).toBe(false);
	await settlePaper(s);
	await settlePaper(s);
	const fresh = session(v);
	await fresh.pdfStore.ensureLoaded(paperId);
	expect(fresh.pdfStore.carrySource(paperId)?.unknownTop.pdfLinks).toEqual({ future: ["a"] });
	expect(v.adapter.files.get(path)).toBe(bytes);
});

for (const surviving of [true, false]) {
	eraseCase("changing the PDF bytes reads newer ink on return with " + (surviving ? "a surviving member" : "no remaining member"), 14, async () => {
		const v = vault(), { s, pane, id } = await reopenPaper(v);
		const bytes = v.pdfs.get("Paper.pdf")!.slice();
		const a = line("a", 100, 100), b = line("b", 100, 160);
		const strokes = surviving ? [a, b] : [a];
		for (const st of strokes) s.pdfStore.commit(id, st);
		const link = await linkStrokes(s, pane, strokes);
		eraseAt(pane, 210, 200, true);
		await settlePaper(s);
		expect(ids(s.pdfStore.strokes(id))).toEqual(surviving ? ["b"] : []);
		expect(fileLinks(v, s, id)).toHaveLength(1);

		mutate(v);
		await s.plugin.onPdfModified("Paper.pdf");
		await settlePaper(s);
		expect(idOf(s, pane)).not.toBe(id);
		expect(fileLinks(v, s, id)).toHaveLength(surviving ? 1 : 0);
		expect.soft(s.pdfStore.generation(id)).toBeNull();

		const remote = line("remote", 100, 220);
		const newer = surviving ? [b, remote] : [remote];
		const links = surviving ? [{ ...link, strokeIds: [b.id] }] : [];
		v.adapter.externalWrite(s.store.path(id), paperBytes(paper(id, newer), links));
		v.pdfs.set("Paper.pdf", bytes);
		await s.plugin.onPdfModified("Paper.pdf");
		await settlePaper(s);
		expect(idOf(s, pane)).toBe(id);
		expect.soft(ids(s.pdfStore.strokes(id)), "returned pane").toEqual(ids(newer));
		expect.soft(s.links.links(id)).toEqual(links);
		const fresh = await reopenPaper(v);
		expect(fresh.id).toBe(id);
		expect(ids(fresh.s.pdfStore.strokes(id)), "fresh pane").toEqual(ids(newer));
		expect(fresh.s.links.links(id)).toEqual(links);
	});
}

eraseCase("restoring held ink and new ink on another page keeps Undo and leaves the write to the caller", 14, async () => {
	const x = line("X", 80, 100, 160), y = line("Y", 80, 180, 160);
	const h = await erasePanes([x, y]);
	const { pane, s, v, id } = h;
	eraseAt(pane, 320, 200, true);
	await h.check("erased", [y]);
	const elsewhere = { ...line("other", 80, 230), page: 2 };
	const restored = [y, elsewhere], links = [group("revision", y.id)];
	const page = paper(id, restored, links);
	const bytes = paperBytes(page, links);
	v.adapter.externalWrite(s.store.path(id), bytes);
	const writes = v.adapter.writeAttempts;
	const schedule = vi.spyOn(s.store, "schedule");
	expect(s.pdfStore.restoreRevision(id, page)).toBe(true);
	expect(await h.check("restored", restored, links)).toBe(bytes);
	expect(schedule).not.toHaveBeenCalled();
	expect(v.adapter.writeAttempts).toBe(writes);
	expect(undo(pane.controller)).toBe(true);
	await h.check("safe return", [x, ...restored], links);
});

for (const method of ["reload", "adopt", "other page"]) {
	eraseCase("a mixed erase never returns whole ink over new pieces after " + method, 14, async () => {
		const x = line("X", 158, 100, 4), y = line("Y", 80, 160, 160);
		const h = await erasePanes([x, y]);
		setTipMode("eraser");
		setEraserWholeStrokes(false);
		h.drag.penDown(at(320, 200), penEv(TIP));
		h.drag.penRaw([at(320, 320)], penEv(TIP));
		h.drag.penUp(penEv(TIP));
		const split = h.live();
		expect(split).toHaveLength(2);
		expect(ids(split)).not.toContain(x.id);
		const page = method === "other page" ? 2 : 1;
		const more = [line("P", 158, 100, 1), line("Q", 161, 100, 1)].map(st => ({ ...st, page }));
		await readInk(h, [...split, ...more], method !== "reload");
		if (page === 1) {
			await refusedReplay(h, false);
			const reopened = await reopenPaper(h.v);
			expect(ids([...reopened.s.pdfStore.strokes(h.id)])).toEqual(ids([...split, ...more]));
		} else {
			expect(undo(h.pane.controller)).toBe(true);
			await h.check("whole ink returns on its own page", [x, y, ...more]);
		}
	});
}

for (const gone of ["2c", "2b"]) {
	eraseCase("mixed erase keeps depth on each page through reopen after removing " + gone, 14, async () => {
		const second = (id: string) => ({ ...line(id, 90, 100), page: 2 });
		const whole = line("1whole", 158, 100, 4), part = line("1part", 80, 160, 160);
		const initial = [second("2a"), whole, second("2c"), second("2d"), part, second("2b")];
		const { pane, peer, drag, live, id, s, v } = await erasePanes(initial);
		setTipMode("eraser");
		setEraserWholeStrokes(false);
		drag.penDown(at(320, 200), penEv(TIP));
		drag.penRaw([at(320, 320)], penEv(TIP));
		drag.penUp(penEv(TIP));
		expect(live().filter(st => st.page === 1)).toHaveLength(2);
		expect(ids(live())).not.toContain(whole.id);
		const removed = initial.find(st => st.id === gone)!;
		expect(peer.controller.emit({ type: "remove", path: id, strokes: [removed], indices: [ids(live()).indexOf(gone)] })).toBe(true);
		expect(undo(pane.controller)).toBe(true);
		await settlePaper(s);
		const expected = initial.filter(st => st.id !== gone);
		const saved: InkStroke[] = JSON.parse(v.adapter.files.get(s.store.path(id))!).strokes;
		const fresh = await reopenPaper(v);
		expect(fresh.id).toBe(id);
		const packed = (strokes: InkStroke[]) => JSON.parse(serializePage(paper(id, strokes))).strokes;
		const reopened = [...fresh.s.pdfStore.strokes(id)];
		for (const strokes of [live(), saved, reopened]) expect(strokes).toHaveLength(expected.length);
		for (const page of [1, 2]) {
			const onPage = (st: InkStroke) => st.page === page;
			const ink = packed(expected.filter(onPage));
			expect(packed(live().filter(onPage)), "live page " + page).toEqual(ink);
			expect(saved.filter(onPage), "saved page " + page).toEqual(ink);
			expect(packed(reopened.filter(onPage)), "reopened page " + page).toEqual(ink);
		}
	});
}
