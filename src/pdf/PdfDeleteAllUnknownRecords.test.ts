import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { PageStore } from "../persistence/PageStore";
import { PdfInkStore } from "./PdfInkStore";
import { parsePage } from "../model/PageData";
import { computeBBox } from "../ink/Stroke";
import type { InkStroke } from "../ink/Stroke";
import { resetTipModeForTest } from "../inline/TipMode";
import { setMouseInk } from "../inline/MouseInk";
import { fakeEl } from "../../test/routerHarness";
import { PdfInkController } from "./PdfInkController";
import { ListingAdapter, lookups, runFind, rowFor } from "../../test/recover/findHarness";
import { replaceRow, REPLACE_WORDS } from "../recover/ReplaceInk";
import { replaceHostFor } from "../recover/ReplaceInkHost";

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

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const SCALE = 2;
const FOLDERS = [".handwriting", "handwriting"];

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

function line(id: string, x: number, y: number): InkStroke {
	const points = [];
	for (let i = 0; i <= 55; i++) points.push({ x: x + i, y, pressure: 0.5, t: i * 8 });
	return { id, page: 1, tool: "pen", color: "#111111", width: 2, createdAt: 0, points, bbox: computeBBox(points, 4) };
}

const ids = (strokes: readonly { id: string }[]) => strokes.map((s) => s.id);

function noteFile(path: string): TFile {
	const name = path.split("/").pop()!;
	return Object.assign(new TFile(), { path, extension: "md", name, basename: name.replace(/\.md$/, "") });
}

function vault() {
	const adapter = new ListingAdapter();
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

async function settle(s: Session) {
	await vi.runAllTimersAsync();
	await s.store.flush();
}

async function open(v: Vault) {
	const s = session(v), pane = await openPane(s), id = s.plugin.pdfIds.get(pane.root) as string;
	await s.pdfStore.ensureLoaded(id);
	await settle(s);
	return { s, pane, id };
}
type Opened = Awaited<ReturnType<typeof open>>;

const filePath = (o: Opened) => o.s.store.path(o.id);
const fileText = (v: Vault, o: Opened) => v.adapter.files.get(filePath(o))!;
function strokesIn(text: string, id: string): InkStroke[] {
	const parsed = parsePage(text, id);
	expect(parsed.damaged ?? false).toBe(false);
	expect(parsed.futureVersion).toBeUndefined();
	return parsed.data.strokes;
}

const BIG = { A: "9007199254740993", B: "9007199254740995" } as const;
const exactText = (value: unknown) => JSON.stringify(value).replace(/"BIG_(A|B)"/g, (_m, k: "A" | "B") => BIG[k]);

const LINK = { id: "ref1", page: 1, strokeIds: ["marked"], target: { path: "Old.md" } };
const field = (serial: unknown) => ({ unrecognized: [{ label: "λ 🚲", flags: [1, false, null] }, 42], code: "xyz", serial });
const record = (serial: unknown, value = "✓ Æ") => ({ kind: "future-note-reference", id: "other-kind", page: 3, body: { value, v: [7, 9], serial } });

async function seed(v: Vault, edit?: (raw: Record<string, unknown>) => void) {
	const o = await open(v);
	const sink = o.pane.controller as unknown as { emit(op: unknown): boolean };
	for (const st of [line("marked", 100, 100), line("plain", 100, 165)]) expect(sink.emit({ type: "add", path: o.id, strokes: [st] })).toBe(true);
	expect(o.s.pdfStore.setLinks(o.id, [LINK]), "premise: the link was made").toBe(true);
	await settle(o.s);
	if (edit) rewrite(v, filePath(o), edit);
	const text = fileText(v, o);
	expect(ids(strokesIn(text, o.id))).toEqual(["marked", "plain"]);
	return { id: o.id, path: filePath(o), text, strokes: strokesIn(text, o.id) };
}

function rewrite(v: Vault, path: string, edit: (raw: Record<string, unknown>) => void): string {
	const raw = JSON.parse(v.adapter.files.get(path)!) as Record<string, unknown>;
	edit(raw);
	v.adapter.externalWrite(path, exactText(raw));
	return v.adapter.files.get(path)!;
}

async function deleteAll(v: Vault, seeded: { id: string; text: string }) {
	const o = await open(v);
	expect(o.id).toBe(seeded.id);
	expect(ids(o.s.pdfStore.strokes(o.id)), "premise: the strokes are read").toEqual(["marked", "plain"]);
	await o.s.plugin.deleteAllPdfInk(o.id, o.s.plugin.pdfFiles.get(o.pane.root));
	await o.s.pdfStore.settle();
	await settle(o.s);
	expect(shown.filter((m) => m.startsWith("Handwriting: removed 2 strokes.")), "premise: Delete all ran and named its copy").toHaveLength(1);
	const copies = [...v.adapter.files.keys()].filter((p) => p.includes("/trash/") && p.endsWith("-wipe.json"));
	expect(copies).toHaveLength(1);
	const copy = copies[0]!;
	expect(v.adapter.files.get(copy), "the copy holds the file as it was, byte for byte").toBe(seeded.text);
	expect(strokesIn(fileText(v, o), o.id), "premise: Delete all took the strokes").toEqual([]);
	return { o, copy };
}

async function restore(v: Vault, copy: string) {
	const cold = await open(v);
	const look = lookups({}, Object.fromEntries(v.pdfs));
	const found = await runFind(v.adapter, FOLDERS, look);
	expect(found.ready).toBe(true);
	const row = rowFor(found, copy);
	expect(row, "the list offers the copy").toMatchObject({ pageId: cold.id, pdf: true, readable: true, canPutBack: true });
	const { plugin } = cold.s;
	plugin.activeInkSurface = () => ({ kind: "pdf", controller: cold.pane.controller });
	plugin.notePathFor = () => null;
	const host = replaceHostFor(plugin, look);
	host.confirm = async () => true;
	const before = fileText(v, cold);
	const result = await replaceRow(row, host);
	await settle(cold.s);
	return { cold, result, before };
}

async function expectStrokesBack(v: Vault, seeded: { id: string; strokes: InkStroke[] }): Promise<string> {
	const again = await open(v);
	expect(again.id).toBe(seeded.id);
	expect(again.s.pdfStore.strokes(seeded.id), "both strokes are back as they were saved").toEqual(seeded.strokes);
	const text = fileText(v, again);
	expect(strokesIn(text, seeded.id), "and the file holds them").toEqual(seeded.strokes);
	return text;
}

async function expectCopyStillListed(v: Vault, copy: string, bytes: string) {
	expect(v.adapter.files.get(copy), "the copy is where it was, as it was").toBe(bytes);
	expect(v.adapter.files.has(copy + ".put-back")).toBe(false);
	const found = await runFind(v.adapter, FOLDERS, lookups({}, Object.fromEntries(v.pdfs)));
	expect(rowFor(found, copy), "Recover ink still lists the copy").toMatchObject({ pdf: true, readable: true, canPutBack: true });
}

it("an unknown record inside the links list: Delete all keeps the list as found, and Restore brings both strokes back with the record byte for byte after a cold reopen", async () => {
	const v = vault();
	const list = [{ ...LINK, extension: field(5) }, record(6)];
	const seeded = await seed(v, (raw) => {
		raw.pdfLinks = list;
	});
	const listText = `"pdfLinks":${exactText(list)}`;
	expect(seeded.text, "premise: the file holds the list").toContain(listText);

	const { copy } = await deleteAll(v, seeded);
	expect(v.adapter.files.get(seeded.path), "Delete all leaves the list as it was, in place and in order").toContain(listText);

	const { result } = await restore(v, copy);
	expect(result, "Restore puts the copy back").toMatchObject({ replaced: true, pageId: seeded.id });
	const back = await expectStrokesBack(v, seeded);
	expect(back, "the record and the link are in the file, byte for byte, in place and in order").toContain(listText);
	expect(v.adapter.files.get(copy + ".put-back"), "the copy is marked put back, its bytes as kept").toBe(seeded.text);
});

for (const where of ["a field of its own", "the links list"] as const) {
	it(`a newer record put in ${where} after Delete all is still in the live file after Restore and a cold reopen, in place`, async () => {
		const v = vault();
		const seeded = await seed(v);
		const { copy } = await deleteAll(v, seeded);
		const later = record(7, "later");
		rewrite(v, seeded.path, (raw) => {
			if (where === "a field of its own") raw.futureRecords = [later];
			else raw.pdfLinks = [later, ...((raw.pdfLinks as unknown[] | undefined) ?? [])];
		});

		const { result } = await restore(v, copy);
		expect(result, "Restore puts the copy back").toMatchObject({ replaced: true, pageId: seeded.id });
		const back = await expectStrokesBack(v, seeded);
		if (where === "a field of its own") {
			expect(back, "the newer field is in the file as it was written").toContain(`"futureRecords":${exactText([later])}`);
			expect(back, "and the link is back").toContain(`"pdfLinks":${exactText([LINK])}`);
		} else {
			expect(back, "the newer record keeps its place, first, and the link comes back after it").toContain(`"pdfLinks":${exactText([later, LINK])}`);
		}
	});
}

declare const process: { versions: { node: string } };
const KEEPS_DIGITS = typeof (JSON as unknown as Record<string, unknown>).rawJSON === "function";

it("from Node 22 on the runtime has JSON.rawJSON, so no cell of this file is left out there", () => {
	expect(KEEPS_DIGITS || Number(process.versions.node.split(".")[0]) < 22, `Node ${process.versions.node}, JSON.rawJSON there: ${KEEPS_DIGITS}`).toBe(true);
});

for (const where of ["a field of its own", "the links list"] as const) {
	it.skipIf(!KEEPS_DIGITS)(`whole numbers past the safe range in a record in ${where} and in a field of the known link keep their digits through Delete all and Restore`, async () => {
		const v = vault();
		const link = { ...LINK, extension: field("BIG_A") };
		const newer = record("BIG_B");
		const seeded = await seed(v, (raw) => {
			raw.pdfLinks = where === "the links list" ? [link, newer] : [link];
			if (where === "a field of its own") raw.futureRecords = [newer];
		});
		const linkText = exactText(link), newerText = exactText(newer);
		expect(seeded.text, "premise: the file holds the numbers as written").toContain(BIG.A);
		expect(seeded.text).toContain(BIG.B);

		const { copy } = await deleteAll(v, seeded);
		const wiped = v.adapter.files.get(seeded.path)!;
		if (where === "a field of its own") {
			expect(wiped, "after Delete all the record's digits are the same").toContain(`"futureRecords":[${newerText}]`);
		} else {
			expect(wiped, "after Delete all the list, the link's field and the record keep their digits").toContain(`"pdfLinks":[${linkText},${newerText}]`);
		}

		const { result } = await restore(v, copy);
		expect(result, "Restore puts the copy back").toMatchObject({ replaced: true, pageId: seeded.id });
		const back = await expectStrokesBack(v, seeded);
		if (where === "a field of its own") {
			expect(back, "after Restore the record's digits are the same").toContain(`"futureRecords":[${newerText}]`);
			expect(back, "and the link's field's").toContain(`"pdfLinks":[${linkText}]`);
		} else {
			expect(back, "after Restore the list keeps every digit").toContain(`"pdfLinks":[${linkText},${newerText}]`);
		}
		expect(back.match(/9007199254740\d+/g)?.sort(), "no other number written in their place").toEqual([BIG.A, BIG.B]);
	});
}

it.skipIf(!KEEPS_DIGITS)("after Restore, a stroke drawn on the open PDF saves with the big numbers' digits as they were", async () => {
	const v = vault();
	const link = { ...LINK, extension: field("BIG_A") };
	const newer = record("BIG_B");
	const seeded = await seed(v, (raw) => {
		raw.pdfLinks = [link];
		raw.futureRecords = [newer];
	});
	const { copy } = await deleteAll(v, seeded);
	const { cold, result } = await restore(v, copy);
	expect(result, "Restore puts the copy back").toMatchObject({ replaced: true, pageId: seeded.id });
	const sink = cold.pane.controller as unknown as { emit(op: unknown): boolean };
	expect(sink.emit({ type: "add", path: cold.id, strokes: [line("later", 100, 230)] }), "premise: the stroke was taken").toBe(true);
	await settle(cold.s);
	const saved = fileText(v, cold);
	expect(ids(strokesIn(saved, cold.id)), "premise: the stroke was saved").toEqual(["marked", "plain", "later"]);
	expect(saved, "the record's digits are the same").toContain(`"futureRecords":[${exactText(newer)}]`);
	expect(saved, "and the link's field's").toContain(`"pdfLinks":[${exactText(link)}]`);
});

for (const where of ["a field of its own", "the links list"] as const) {
	it(`a record in ${where} changed after Delete all: Restore refuses in the existing words, the copy stays listed, and the live file is unchanged`, async () => {
		const v = vault();
		const seeded = await seed(v, (raw) => {
			if (where === "a field of its own") raw.futureRecords = [record(1, "first")];
			else raw.pdfLinks = [LINK, record(1, "first")];
		});
		const { copy } = await deleteAll(v, seeded);
		rewrite(v, seeded.path, (raw) => {
			if (where === "a field of its own") raw.futureRecords = [record(2, "second")];
			else raw.pdfLinks = [LINK, record(2, "second")];
		});

		const { cold, result, before } = await restore(v, copy);
		expect(result, "refused in the existing words").toEqual({ replaced: false, reason: REPLACE_WORDS.pdfHasInk });
		expect(fileText(v, cold), "the live file's bytes are unchanged").toBe(before);
		expect(before, "and it holds the later record").toContain(exactText(record(2, "second")));
		expect(cold.s.pdfStore.strokes(cold.id), "no stroke was put on the open PDF").toEqual([]);
		await expectCopyStillListed(v, copy, seeded.text);
	});
}

const ROUNDED = { A: "9007199254740992", B: "9007199254740996" } as const;

async function drawAndUndo(v: Vault, seeded: { id: string }): Promise<string> {
	const o = await open(v);
	expect(o.id).toBe(seeded.id);
	const pen = o.pane.controller as unknown as { emit(op: unknown): boolean; historyStep(redo: boolean): boolean };
	expect(pen.emit({ type: "add", path: o.id, strokes: [line("scribble", 300, 400)] }), "premise: the stroke was taken").toBe(true);
	await settle(o.s);
	expect(ids(strokesIn(fileText(v, o), o.id)), "premise: the stroke was saved").toEqual(["scribble"]);
	expect(pen.historyStep(false), "premise: the stroke was undone").toBe(true);
	await settle(o.s);
	const text = fileText(v, o);
	expect(strokesIn(text, o.id), "premise: the file holds no stroke again").toEqual([]);
	return text;
}

async function withoutRawJson<T>(run: () => Promise<T>): Promise<T> {
	if (!KEEPS_DIGITS) return run();
	const json = JSON as unknown as Record<string, unknown>;
	const kept = ["rawJSON", "isRawJSON"].map((key) => [key, Object.getOwnPropertyDescriptor(JSON, key)] as const);
	expect(typeof json.rawJSON, "premise: this runtime has JSON.rawJSON").toBe("function");
	for (const [key] of kept) delete json[key];
	try {
		return await run();
	} finally {
		for (const [key, descriptor] of kept) if (descriptor) Object.defineProperty(JSON, key, descriptor);
	}
}

for (const form of ["a field of its own", "a record in the links list"] as const) {
	it.skipIf(!KEEPS_DIGITS)(`a big number in ${form}, written rounded by a save after a fresh read: Restore after Delete all brings both strokes back and keeps the live file's digits`, async () => {
		const v = vault();
		const future = { n: "BIG_A" };
		const newer = record("BIG_A");
		const seeded = await seed(v, (raw) => {
			if (form === "a field of its own") raw.future = future;
			else raw.pdfLinks = [LINK, newer];
		});
		const kept = form === "a field of its own" ? `"future":${exactText(future)}` : `"pdfLinks":${exactText([LINK, newer])}`;
		const rounded = kept.replace(BIG.A, ROUNDED.A);
		const { copy } = await deleteAll(v, seeded);
		expect(v.adapter.files.get(seeded.path), "premise: Delete all keeps the digits").toContain(kept);
		const saved = await drawAndUndo(v, seeded);
		expect(saved, "premise: the save after a fresh read wrote the number rounded").toContain(rounded);
		expect(saved).not.toContain(BIG.A);

		const { result } = await restore(v, copy);
		expect(result, "Restore puts the copy back").toMatchObject({ replaced: true, pageId: seeded.id });
		const back = await expectStrokesBack(v, seeded);
		expect(back, "the live file's field is kept as the live file wrote it").toContain(rounded);
		expect(back.match(/9007199254740\d+/g), "no other number written in its place").toEqual([ROUNDED.A]);
		expect(v.adapter.files.get(copy + ".put-back"), "the copy is marked put back, its bytes as kept").toBe(seeded.text);
	});
}

it("Delete all run twice with a fresh read and a stroke between: Restore of the first copy brings its two strokes back", async () => {
	const v = vault();
	const seeded = await seed(v, (raw) => {
		raw.future = { n: "BIG_A" };
	});
	const { copy: first } = await deleteAll(v, seeded);
	const o = await open(v);
	const sink = o.pane.controller as unknown as { emit(op: unknown): boolean };
	expect(sink.emit({ type: "add", path: o.id, strokes: [line("later", 100, 230)] }), "premise: the stroke was taken").toBe(true);
	await settle(o.s);
	expect(fileText(v, o), "premise: the save after a fresh read wrote the number rounded").toContain(`"future":{"n":${ROUNDED.A}}`);

	const again = await open(v);
	expect(ids(again.s.pdfStore.strokes(again.id)), "premise: the later stroke is read").toEqual(["later"]);
	await again.s.plugin.deleteAllPdfInk(again.id, again.s.plugin.pdfFiles.get(again.pane.root));
	await again.s.pdfStore.settle();
	await settle(again.s);
	expect(shown.filter((m) => m.startsWith("Handwriting: removed 1 stroke.")), "premise: the second Delete all ran").toHaveLength(1);
	expect([...v.adapter.files.keys()].filter((p) => p.includes("/trash/") && p.endsWith("-wipe.json")), "premise: two copies").toHaveLength(2);
	expect(strokesIn(fileText(v, again), again.id), "premise: the second Delete all took the stroke").toEqual([]);

	const { result } = await restore(v, first);
	expect(result, "Restore puts the first copy back").toMatchObject({ replaced: true, pageId: seeded.id });
	const back = await expectStrokesBack(v, seeded);
	expect(back, "the live file's field is kept as the live file wrote it").toContain(`"future":{"n":${ROUNDED.A}}`);
	expect(v.adapter.files.get(first + ".put-back"), "the first copy is marked put back, its bytes as kept").toBe(seeded.text);
});

for (const restoreOn of ["a runtime that has it", "that runtime too"] as const) {
	it.skipIf(restoreOn === "a runtime that has it" && !KEEPS_DIGITS)(`Delete all on a runtime with no JSON.rawJSON writes a big number rounded; Restore on ${restoreOn} brings both strokes back`, async () => {
		const v = vault();
		const seeded = await seed(v, (raw) => {
			raw.future = { n: "BIG_A" };
		});
		const { copy } = await withoutRawJson(() => deleteAll(v, seeded));
		expect(v.adapter.files.get(seeded.path), "premise: that runtime's Delete all wrote the number rounded").toContain(`"future":{"n":${ROUNDED.A}}`);

		const { result } = restoreOn === "a runtime that has it" ? await restore(v, copy) : await withoutRawJson(() => restore(v, copy));
		expect(result, "Restore puts the copy back").toMatchObject({ replaced: true, pageId: seeded.id });
		const back = await expectStrokesBack(v, seeded);
		expect(back, "the live file's field is kept as the live file wrote it").toContain(`"future":{"n":${ROUNDED.A}}`);
		expect(v.adapter.files.get(copy + ".put-back"), "the copy is marked put back, its bytes as kept").toBe(seeded.text);
	});
}

for (const form of ["a field of its own", "a record in the links list"] as const) {
	it(`a big number in ${form} that truly differs from the copy's: Restore refuses in the existing words, the copy stays listed, and the live file is unchanged`, async () => {
		const v = vault();
		const seeded = await seed(v, (raw) => {
			if (form === "a field of its own") raw.future = { n: "BIG_A" };
			else raw.pdfLinks = [LINK, record("BIG_A")];
		});
		const { copy } = await deleteAll(v, seeded);
		rewrite(v, seeded.path, (raw) => {
			if (form === "a field of its own") raw.future = { n: "BIG_B" };
			else raw.pdfLinks = [LINK, record("BIG_B")];
		});

		const { cold, result, before } = await restore(v, copy);
		expect(result, "refused in the existing words").toEqual({ replaced: false, reason: REPLACE_WORDS.pdfHasInk });
		expect(fileText(v, cold), "the live file's bytes are unchanged").toBe(before);
		expect(before, "and it holds the other number").toContain(BIG.B);
		expect(cold.s.pdfStore.strokes(cold.id), "no stroke was put on the open PDF").toEqual([]);
		await expectCopyStillListed(v, copy, seeded.text);
	});
}

it("a record of another kind naming the stroke of the copy's link, put in the links list after Delete all: Restore keeps the record and brings the link back whole", async () => {
	const v = vault();
	const seeded = await seed(v);
	const { copy } = await deleteAll(v, seeded);
	const other = { ...record(4), strokeIds: ["marked"] };
	rewrite(v, seeded.path, (raw) => {
		raw.pdfLinks = [other, ...((raw.pdfLinks as unknown[] | undefined) ?? [])];
	});

	const { result } = await restore(v, copy);
	expect(result, "Restore puts the copy back").toMatchObject({ replaced: true, pageId: seeded.id });
	const back = await expectStrokesBack(v, seeded);
	expect(back, "the record keeps its place, first, and the link comes back whole after it").toContain(`"pdfLinks":${exactText([other, LINK])}`);
});
