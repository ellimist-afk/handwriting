import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { PageStore } from "../persistence/PageStore";
import { PdfInkStore } from "./PdfInkStore";
import { parsePage } from "../model/PageData";
import { computeBBox } from "../ink/Stroke";
import type { InkStroke } from "../ink/Stroke";
import type { PenSample } from "../input/PointerRouter";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";
import { setMouseInk } from "../inline/MouseInk";
import { fakeEl } from "../../test/routerHarness";
import { PdfInkController } from "./PdfInkController";
import { ListingAdapter, lookups, runFind, rowFor } from "../../test/recover/findHarness";
import { replaceRow, REPLACE_WORDS } from "../recover/ReplaceInk";
import { replaceHostFor } from "../recover/ReplaceInkHost";

type Menu = {
	app: unknown;
	getItems(): TFile[];
	getItemText(f: TFile): string;
	onClose(): void;
	onChooseItem(f: TFile): void;
};
const picker = vi.hoisted(() => ({ current: null as Menu | null }));
const shown = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class Notice {
		constructor(message: string) {
			shown.push(message);
		}
	}
	class FuzzySuggestModal {
		constructor(public app: unknown) {}
		setPlaceholder(_s: string) {}
		open() {
			picker.current = this as unknown as Menu;
		}
		onClose() {
			picker.current = null;
		}
	}
	return { ...actual, Notice, FuzzySuggestModal };
});
const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({ probeViewer: () => probe.current, viewerCanvasOf: () => null, wholePageCanvasOf: () => null }));

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const SCALE = 2;
const TIP = 1;
const FOLDERS = [".handwriting", "handwriting"];

type PdfLink = { id: string; page: number; strokeIds: string[]; target: { path: string } };
type ClearStore = { dropLinksCleared(id: string, cleared: readonly InkStroke[], copied: readonly PdfLink[]): void };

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
	picker.current = null;
	vi.spyOn(PdfInkController.prototype, "mount").mockImplementation(() => {});
	scroller = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
	scroller.querySelector = () => null;
	probe.current = {
		scroller, scaleFactor: SCALE, scaleSource: "test",
		pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true }],
	};
});
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function line(id: string, x: number, y: number, length = 55): InkStroke {
	const points = [];
	for (let i = 0; i <= length; i++) points.push({ x: x + i, y, pressure: 0.5, t: i * 8 });
	return { id, page: 1, tool: "pen", color: "#111111", width: 2, createdAt: 0, points, bbox: computeBBox(points, 4) };
}

const ids = (strokes: readonly { id: string }[]) => strokes.map((s) => s.id);

function noteFile(path: string): TFile {
	const name = path.split("/").pop()!;
	return Object.assign(new TFile(), { path, extension: "md", name, basename: name.replace(/\.md$/, "") });
}

interface Stage {
	path: string;
	bytes: string;
	release: () => void;
}

class BackupGateAdapter extends ListingAdapter {
	paused = false;
	readonly stages: Stage[] = [];
	private waiters: Array<((s: Stage) => void) | undefined> = [];

	stage(n: number): Promise<Stage> {
		const existing = this.stages[n];
		if (existing) return Promise.resolve(existing);
		return new Promise<Stage>((resolve) => {
			this.waiters[n] = resolve;
		});
	}

	override async write(path: string, bytes: string): Promise<void> {
		if (this.paused && path.includes("/trash/")) {
			let release!: () => void;
			const gate = new Promise<void>((r) => {
				release = r;
			});
			const stage: Stage = { path, bytes, release };
			const index = this.stages.length;
			this.stages.push(stage);
			this.waiters[index]?.(stage);
			await gate;
		}
		await super.write(path, bytes);
	}
}

function vault() {
	const adapter = new BackupGateAdapter();
	const bytes = new TextEncoder().encode("%PDF-1.4\n" + "x".repeat(70000) + "\n%%EOF\n");
	const notes = new Set(["Old.md", "New.md"]);
	const data = { current: null as Record<string, unknown> | null };
	const local = new Map<string, unknown>();
	return { adapter, pdfs: new Map([["Paper.pdf", bytes]]), notes, data, local };
}
type Vault = ReturnType<typeof vault>;

type Leaf = { view: { file: { path: string } | undefined; containerEl: HTMLElement } };
type Pane = { root: HTMLElement; leaf: Leaf; controller: PdfInkController };

function session(v: Vault) {
	const store = new PageStore({ vault: { adapter: v.adapter } } as never);
	const pdfStore = new PdfInkStore();
	pdfStore.attachHost({
		load: (id, options) => store.load(id, options),
		schedule: (id, data) => store.schedule(id, data),
		notice: (message) => {
			shown.push(message);
		},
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
	return { store, pdfStore, plugin, app, leaves, resolutions };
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
	expect(s.plugin.pdfIds.get(root), "premise: the pane has a PDF identity").toMatch(/^pdf-[0-9a-f]+(?:-\d+)?$/);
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

function select(pane: Pane, strokes: InkStroke[]) {
	setTipMode("lasso");
	contact(pane.controller, around(...strokes));
	expect(pane.controller.hasSelection, "premise: the lasso selected the strokes").toBe(true);
}

async function settle(s: Session) {
	await vi.runAllTimersAsync();
	await s.store.flush();
}

async function open(v: Vault) {
	const s = session(v), pane = await openPane(s), id = idOf(s, pane);
	await s.pdfStore.ensureLoaded(id);
	await settle(s);
	return { s, pane, id };
}
type Opened = Awaited<ReturnType<typeof open>>;

function answerPicker(s: Session, target: string) {
	const modal = picker.current;
	expect(modal, "premise: the picker is open").not.toBeNull();
	expect(modal!.app).toBe(s.app);
	const file = modal!.getItems().find((f) => f.path === target);
	expect(file, "premise: the note is in the picker's list").toBeInstanceOf(TFile);
	modal!.onClose();
	modal!.onChooseItem(file!);
}

async function link(pane: Pane, s: Session, id: string, strokeIds: string[], target: string) {
	select(pane, s.pdfStore.strokes(id).filter((x) => strokeIds.includes(x.id)));
	expect([...pane.controller.selected].sort()).toEqual([...strokeIds].sort());
	const action = pane.controller.linkSelected();
	expect(action, "premise: the link is offered").not.toBeNull();
	if (picker.current) answerPicker(s, target);
	const outcome = await action;
	await vi.advanceTimersByTimeAsync(0);
	return outcome;
}

function draw(o: Opened, ...strokes: InkStroke[]) {
	const sink = o.pane.controller as unknown as { emit(op: unknown): boolean };
	for (const st of strokes) expect(sink.emit({ type: "add", path: o.id, strokes: [st] }), "premise: the stroke was taken").toBe(true);
}

type State = { strokes: readonly InkStroke[]; links: readonly PdfLink[] };
const live = (s: Session, id: string): State => ({ strokes: s.pdfStore.strokes(id), links: s.pdfStore.links(id) });
function sorted(state: State) {
	const placed = (l: PdfLink) => state.strokes.some((x) => x.page === l.page && l.strokeIds.includes(x.id));
	return {
		strokes: ids(state.strokes),
		attached: state.links.filter(placed).map((l) => l.target.path),
		withoutStroke: state.links.filter((l) => !placed(l)).map((l) => l.target.path),
	};
}
function decoded(text: string, id: string): State {
	const parsed = parsePage(text, id);
	expect(parsed.damaged ?? false).toBe(false);
	expect(parsed.futureVersion).toBeUndefined();
	expect(parsed.data.pageId).toBe(id);
	expect(Object.hasOwn(parsed.data.unknownTop, "pdfLinks"), "the links field reads as links").toBe(false);
	return { strokes: parsed.data.strokes, links: parsed.data.pdfLinks ?? [] };
}
const liveFile = (v: Vault, o: { s: Session; id: string }) => v.adapter.files.get(o.s.store.path(o.id))!;
const trashFiles = (v: Vault) => [...v.adapter.files.keys()].filter((p) => p.includes("/trash/")).sort();

async function seed(v: Vault, linked: string[] | null) {
	const o = await open(v);
	draw(o, line("marked", 100, 100), line("plain", 100, 165));
	if (linked) expect(await link(o.pane, o.s, o.id, linked, "Old.md"), "premise: the link was made").toBe("linked");
	await settle(o.s);
	const saved = decoded(liveFile(v, o), o.id);
	expect(ids(saved.strokes)).toEqual(["marked", "plain"]);
	if (linked) expect(saved.links).toMatchObject([{ page: 1, strokeIds: linked, target: { path: "Old.md" } }]);
	else expect(saved.links).toEqual([]);
	return { id: o.id, saved };
}

async function deleteAll(v: Vault, s: Session, a: Pane, id: string, during?: () => Promise<void>): Promise<string> {
	const disk = v.adapter;
	const n = disk.stages.length;
	const clears = vi.spyOn(s.pdfStore, "replaceAll");
	const before = shown.length;
	disk.paused = true;
	const wipe = s.plugin.deleteAllPdfInk(id, s.plugin.pdfFiles.get(a.root)) as Promise<void>;
	const stage = (await Promise.race([
		disk.stage(n),
		wipe.then(() => {
			throw Error("Delete all ended before its trash write " + JSON.stringify(shown));
		}),
	])) as Stage;
	try {
		expect(disk.files.has(stage.path), "premise: the copy has not landed").toBe(false);
		await during?.();
		expect(clears, "premise: nothing is cleared while the copy is written").not.toHaveBeenCalled();
	} finally {
		disk.paused = false;
		stage.release();
	}
	await wipe;
	await s.pdfStore.settle();
	await settle(s);
	expect(clears.mock.calls, "premise: Delete all cleared the ink").toEqual([[id, []]]);
	clears.mockRestore();
	expect(disk.files.get(stage.path), "the copy holds the bytes captured").toBe(stage.bytes);
	const count = (JSON.parse(stage.bytes) as { strokes: unknown[] }).strokes.length;
	expect(shown.slice(before).filter((m) => m.includes("removed")), "Delete all named its copy").toEqual([
		"Handwriting: removed " + (count === 1 ? "1 stroke" : count + " strokes") + ". A copy is kept in " + stage.path + ".",
	]);
	expect(s.store.hasQueuedWrite(id)).toBe(false);
	return stage.path;
}

async function restore(v: Vault, copy: string, at?: { s: Session; pane: Pane; id: string }) {
	const cold = at ?? (await open(v));
	const look = lookups({}, Object.fromEntries(v.pdfs));
	const found = await runFind(v.adapter, FOLDERS, look);
	expect(found.ready).toBe(true);
	expect(found.unchecked).toBe(false);
	const row = rowFor(found, copy);
	expect(row, "the list offers the copy").toMatchObject({ pageId: cold.id, pdf: true, readable: true, canPutBack: true });
	const { plugin } = cold.s;
	plugin.activeInkSurface = () => ({ kind: "pdf", controller: cold.pane.controller });
	plugin.notePathFor = () => null;
	const host = replaceHostFor(plugin, look);
	const questions: string[] = [];
	host.confirm = async (question) => {
		questions.push(question);
		return true;
	};
	const result = await replaceRow(row, host);
	await settle(cold.s);
	return { cold, result, questions };
}

function tagAt(c: PdfInkController, linkId: string): { x: number; y: number } | null {
	const chrome = c as unknown as { pdfLinkChromeAt(page: number, p: { x: number; y: number }): string | null };
	for (let y = 0; y <= 800; y += 4) {
		for (let x = 0; x <= 600; x += 4) if (chrome.pdfLinkChromeAt(1, { x, y }) === linkId) return { x, y };
	}
	return null;
}

async function clickTag(pane: Pane, linkId: string) {
	const p = tagAt(pane.controller, linkId);
	expect(p, `the tag of ${linkId} is drawn`).not.toBeNull();
	const listener = scroller.handlers.get("click");
	expect(listener, "the pane listens for a click on its scroller").toBeDefined();
	setMouseInk(false);
	listener!({
		type: "click", pointerType: "mouse", clientX: p!.x, clientY: p!.y, button: 0, buttons: 0, target: scroller,
		preventDefault: vi.fn(), stopPropagation: vi.fn(),
	} as unknown as Event);
	await vi.advanceTimersByTimeAsync(0);
}

async function expectBackWithTag(v: Vault, id: string, saved: State, stroke: string, note: string) {
	const again = await open(v);
	expect(again.id).toBe(id);
	const back = live(again.s, id);
	expect(back.strokes, "both strokes are back as they were saved").toEqual(saved.strokes);
	expect(decoded(liveFile(v, again), id).strokes, "and so the file holds them").toEqual(saved.strokes);
	expect(sorted(back), "one link, on its stroke").toMatchObject({ attached: [note], withoutStroke: [] });
	const tagged = back.links.filter((l) => l.strokeIds.includes(stroke));
	expect(tagged, `one link names ${stroke}`).toHaveLength(1);
	await clickTag(again.pane, tagged[0]!.id);
	expect(again.s.app.workspace.openLinkText.mock.calls, "the tag opens the right note").toEqual([[note, "Paper.pdf", false]]);
	return again;
}

for (const where of ["after a cold reopen", "in the same session"] as const) {
	it(`Delete all takes a link with its strokes; Restore ${where} brings both strokes back and the tag opens Old.md`, async () => {
		const v = vault();
		const { id, saved } = await seed(v, ["marked"]);
		const { s, pane: a } = await open(v);
		const b = await openPane(s);
		expect(live(s, id)).toEqual(saved);

		const copy = await deleteAll(v, s, a, id);
		expect(decoded(v.adapter.files.get(copy)!, id), "the copy holds both strokes and the link").toEqual(saved);
		expect.soft(sorted(live(s, id)), "no stroke, and no link left without one, in either pane").toEqual({ strokes: [], attached: [], withoutStroke: [] });
		expect.soft(sorted(decoded(liveFile(v, { s, id }), id)), "nor in the ink file").toEqual({ strokes: [], attached: [], withoutStroke: [] });
		expect(a.controller.idle && b.controller.idle).toBe(true);

		const { result, questions } = await restore(v, copy, where === "in the same session" ? { s, pane: a, id } : undefined);
		expect(result, "Restore puts the copy back").toMatchObject({ replaced: true, pageId: id });
		expect(questions, "after its one question").toHaveLength(1);
		if (where === "in the same session") {
			expect(live(s, id), "both panes show the strokes and the link again").toEqual(saved);
		}
		await expectBackWithTag(v, id, saved, "marked", "Old.md");
	});
}

it("an ink file left with the link and no stroke, as Delete all left it before, takes its copy back and the tag opens Old.md", async () => {
	const v = vault();
	const { id, saved } = await seed(v, ["marked"]);
	const { s, pane: a } = await open(v);
	const copy = await deleteAll(v, s, a, id);
	const path = s.store.path(id);
	v.adapter.externalWrite(path, JSON.stringify({ ...JSON.parse(v.adapter.files.get(path)!), pdfLinks: saved.links }));
	expect(sorted(decoded(liveFile(v, { s, id }), id))).toEqual({ strokes: [], attached: [], withoutStroke: ["Old.md"] });

	const { result } = await restore(v, copy);
	expect(result, "Restore puts the copy back").toMatchObject({ replaced: true, pageId: id });
	await expectBackWithTag(v, id, saved, "marked", "Old.md");
});

for (const [how, where] of [
	["the lasso", "after a cold reopen"],
	["the lasso", "in the same session"],
	["the tag of a note that is gone", "after a cold reopen"],
] as const) {
	it(`a relink to New.md by ${how}, accepted while the copy is written, wins: Restore ${where} brings both strokes back and the tag opens New.md`, async () => {
		const v = vault();
		const { id, saved } = await seed(v, ["marked"]);
		const { s, pane: a } = await open(v);
		const b = await openPane(s);
		const was = saved.links[0]!;

		const copy = await deleteAll(v, s, a, id, async () => {
			if (how === "the lasso") {
				expect(await link(b, s, id, ["marked"], "New.md"), "premise: the relink was accepted").toBe("linked");
				expect(s.pdfStore.links(id), "premise: a new record").toMatchObject([{ strokeIds: ["marked"], target: { path: "New.md" } }]);
				expect(s.pdfStore.links(id)[0]!.id).not.toBe(was.id);
			} else {
				v.notes.delete("Old.md");
				await clickTag(b, was.id);
				answerPicker(s, "New.md");
				await vi.advanceTimersByTimeAsync(0);
				expect(s.pdfStore.links(id), "premise: the same record, retargeted").toEqual([{ ...was, target: { path: "New.md" } }]);
			}
			expect(ids(s.pdfStore.strokes(id)), "premise: the strokes are untouched").toEqual(["marked", "plain"]);
		});
		expect(decoded(v.adapter.files.get(copy)!, id), "the copy was taken before the relink: Old.md").toEqual(saved);
		expect(sorted(decoded(liveFile(v, { s, id }), id)), "the later choice is kept in the ink file, with no stroke").toEqual({
			strokes: [], attached: [], withoutStroke: ["New.md"],
		});

		const { result } = await restore(v, copy, where === "in the same session" ? { s, pane: a, id } : undefined);
		expect(result, "Restore puts the copy back").toMatchObject({ replaced: true, pageId: id });
		const again = await expectBackWithTag(v, id, saved, "marked", "New.md");
		expect(again.s.app.workspace.openLinkText, "the older target is not opened").not.toHaveBeenCalledWith("Old.md", expect.anything(), expect.anything());
	});
}

it("after a relink kept through Delete all, new ink on the PDF can still be linked in the same session", async () => {
	const v = vault();
	const { id } = await seed(v, ["marked"]);
	const o = await open(v);
	const b = await openPane(o.s);
	await deleteAll(v, o.s, o.pane, id, async () => {
		expect(await link(b, o.s, id, ["marked"], "New.md")).toBe("linked");
	});
	draw(o, line("fresh", 100, 300));
	expect(await link(o.pane, o.s, id, ["fresh"], "Old.md"), "the new stroke takes a link").toBe("linked");
	await settle(o.s);
	expect(sorted(decoded(liveFile(v, o), id))).toEqual({ strokes: ["fresh"], attached: ["Old.md"], withoutStroke: ["New.md"] });
});

it("after Delete all on a linked PDF, new ink can be linked in the same session", async () => {
	const v = vault();
	const { id } = await seed(v, ["marked"]);
	const o = await open(v);
	await deleteAll(v, o.s, o.pane, id);
	draw(o, line("fresh", 100, 300));
	expect(await link(o.pane, o.s, id, ["fresh"], "New.md"), "the new stroke takes a link").toBe("linked");
	await settle(o.s);
	expect(sorted(decoded(liveFile(v, o), id))).toEqual({ strokes: ["fresh"], attached: ["New.md"], withoutStroke: [] });
});

it("a PDF with no link: Delete all and Restore bring both strokes back, and no link appears", async () => {
	const v = vault();
	const { id, saved } = await seed(v, null);
	const { s, pane: a } = await open(v);

	const copy = await deleteAll(v, s, a, id);
	expect(decoded(v.adapter.files.get(copy)!, id)).toEqual(saved);
	expect(sorted(decoded(liveFile(v, { s, id }), id))).toEqual({ strokes: [], attached: [], withoutStroke: [] });
	expect(JSON.parse(liveFile(v, { s, id })), "no links field is written where none was").not.toHaveProperty("pdfLinks");

	const { result } = await restore(v, copy);
	expect(result).toMatchObject({ replaced: true, pageId: id });
	const again = await open(v);
	expect(live(again.s, id).strokes, "both strokes are back as they were saved").toEqual(saved.strokes);
	expect(live(again.s, id).links).toEqual([]);
	expect(JSON.parse(liveFile(v, again))).not.toHaveProperty("pdfLinks");
});

it("a lasso delete of one of two linked strokes keeps the link, and its tag opens the note after a cold reopen", async () => {
	const v = vault();
	const { id, saved } = await seed(v, ["marked", "plain"]);
	const o = await open(v);
	const made = saved.links[0]!;
	select(o.pane, [o.s.pdfStore.strokes(id).find((x) => x.id === "marked")!]);
	expect(o.pane.controller.deleteSelection(), "premise: Delete took the stroke").toBe(true);
	await settle(o.s);
	expect(ids(o.s.pdfStore.strokes(id))).toEqual(["plain"]);
	expect(o.s.pdfStore.links(id), "the link is as it was").toEqual([made]);
	expect(decoded(liveFile(v, o), id).links, "on file too").toEqual([made]);
	expect(trashFiles(v), "a lasso delete makes no copy").toEqual([]);

	const again = await open(v);
	expect(ids(again.s.pdfStore.strokes(id))).toEqual(["plain"]);
	const kept = again.s.pdfStore.links(id);
	expect(kept).toMatchObject([{ id: made.id, target: { path: "Old.md" } }]);
	expect(kept[0]!.strokeIds).toContain("plain");
	await clickTag(again.pane, made.id);
	expect(again.s.app.workspace.openLinkText.mock.calls).toEqual([["Old.md", "Paper.pdf", false]]);
});

for (const where of ["after a cold reopen", "in the same session"] as const) {
	it(`a link that still names a stroke deleted earlier goes with its last stroke when Delete all runs ${where}, and Restore brings it back`, async () => {
		const v = vault();
		const { id, saved } = await seed(v, ["marked", "plain"]);
		const first = await open(v);
		select(first.pane, [first.s.pdfStore.strokes(id).find((x) => x.id === "marked")!]);
		expect(first.pane.controller.deleteSelection(), "premise: Delete took the stroke").toBe(true);
		await settle(first.s);
		const onFile = decoded(liveFile(v, first), id);
		expect(ids(onFile.strokes)).toEqual(["plain"]);
		expect(onFile.links, "premise: the file's link still names the stroke deleted").toEqual(saved.links);

		const o = where === "in the same session" ? first : await open(v);
		const copy = await deleteAll(v, o.s, o.pane, id);
		expect(decoded(v.adapter.files.get(copy)!, id)).toEqual(onFile);
		expect(sorted(live(o.s, id)), "no link is left without a stroke").toEqual({ strokes: [], attached: [], withoutStroke: [] });
		expect(sorted(decoded(liveFile(v, o), id)), "nor in the ink file").toEqual({ strokes: [], attached: [], withoutStroke: [] });

		const { result } = await restore(v, copy);
		expect(result, "Restore puts the copy back").toMatchObject({ replaced: true, pageId: id });
		await expectBackWithTag(v, id, onFile, "plain", "Old.md");
	});
}

it("Delete all leaves a link that names a stroke still there, one the copy does not hold, and a links field it cannot read", async () => {
	const v = vault();
	const { id, saved } = await seed(v, ["marked"]);
	const o = await open(v);
	draw(o, line("third", 100, 230));
	expect(await link(o.pane, o.s, id, ["plain", "third"], "New.md")).toBe("linked");
	await settle(o.s);
	const [old, both] = o.s.pdfStore.links(id) as [PdfLink, PdfLink];
	expect([old.target.path, both.target.path]).toEqual(["Old.md", "New.md"]);
	const store = o.s.pdfStore as unknown as ClearStore;

	const cleared = o.s.pdfStore.strokes(id).filter((x) => x.id !== "third");
	expect(ids(cleared)).toEqual(["marked", "plain"]);
	o.s.pdfStore.replaceAll(id, o.s.pdfStore.strokes(id).filter((x) => x.id === "third"));
	store.dropLinksCleared(id, cleared, [{ ...old, target: { path: "Other.md" } }, { ...both, extra: 1 } as PdfLink]);
	expect(o.s.pdfStore.links(id)).toEqual([old, both]);
	store.dropLinksCleared(id, cleared, [old, both]);
	expect(o.s.pdfStore.links(id), "the link on the stroke that stays is untouched").toEqual([both]);
	await settle(o.s);
	expect(decoded(liveFile(v, o), id)).toMatchObject({ links: [both] });
	expect(saved.links).toEqual([old]);

	const future = { later: [{ id: "x", strokes: ["third"] }] };
	v.adapter.files.set(o.s.store.path(id), JSON.stringify({ ...JSON.parse(liveFile(v, o)), pdfLinks: future }));
	const cold = await open(v);
	expect(ids(cold.s.pdfStore.strokes(id))).toEqual(["third"]);
	await deleteAll(v, cold.s, cold.pane, id);
	const after = JSON.parse(liveFile(v, cold));
	expect(after.strokes).toEqual([]);
	expect(after.pdfLinks, "the field this version cannot read is as it was").toEqual(future);
});

it("Restore still refuses a PDF that holds a stroke, linked or not, and writes nothing", async () => {
	const v = vault();
	const { id } = await seed(v, ["marked"]);
	const { s, pane: a } = await open(v);
	const copy = await deleteAll(v, s, a, id);

	for (const linked of [false, true]) {
		const o = await open(v);
		if (!linked) draw(o, line("later", 100, 300));
		else expect(await link(o.pane, o.s, id, ["later"], "New.md")).toBe("linked");
		await settle(o.s);
		const before = liveFile(v, o);
		expect(sorted(decoded(before, id))).toEqual({ strokes: ["later"], attached: linked ? ["New.md"] : [], withoutStroke: [] });
		const files = [...v.adapter.files.keys()].sort();

		const { result, questions } = await restore(v, copy);
		expect(result, "refused in the same words").toEqual({ replaced: false, reason: REPLACE_WORDS.pdfHasInk });
		expect(questions, "before any question").toEqual([]);
		expect(liveFile(v, o), "the PDF's ink file is untouched").toBe(before);
		expect([...v.adapter.files.keys()].sort(), "no file made, moved or renamed: the copy is still listed").toEqual(files);
	}
});

it("a PDF emptied by a lasso delete, its link still on file with no stroke, takes an older copy back and keeps that link record", async () => {
	const v = vault();
	const first = await open(v);
	const id = first.id;
	draw(first, line("first", 100, 40));
	await settle(first.s);
	const firstSaved = decoded(liveFile(v, first), id);
	const copy = await deleteAll(v, first.s, first.pane, id);

	const { saved } = await seed(v, ["marked"]);
	const o = await open(v);
	select(o.pane, [...o.s.pdfStore.strokes(id)]);
	expect(o.pane.controller.deleteSelection(), "premise: Delete took both strokes").toBe(true);
	await settle(o.s);
	expect(sorted(decoded(liveFile(v, o), id)), "premise: no stroke, the link still on file").toEqual({ strokes: [], attached: [], withoutStroke: ["Old.md"] });

	const { result } = await restore(v, copy);
	expect(result, "a PDF with no stroke takes the copy").toMatchObject({ replaced: true, pageId: id });
	const again = await open(v);
	expect(live(again.s, id).strokes, "the copy's stroke is back as saved").toEqual(firstSaved.strokes);
	expect(decoded(liveFile(v, again), id).links, "the record that was on file is kept").toEqual(saved.links);
	expect(live(again.s, id).links, "and draws no tag, having no stroke").toEqual([]);
});
