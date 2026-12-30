import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transformSync } from "esbuild";

declare const setImmediate: (run: () => void) => unknown;
type Size = { wPt: number; hPt: number };
interface Asked { root: unknown; page: number; answer(size: Size | null): void; fail(): void }

const probe = vi.hoisted(() => ({ views: new Map<unknown, unknown>(), asked: [] as Asked[], said: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(message: string) {
			probe.said.push(message);
		}
	},
}));
vi.mock("./PdfViewerProbe", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	probeViewer: (root: unknown) => probe.views.get(root) ?? null,
	viewerCanvasOf: () => null,
	wholePageCanvasOf: () => null,
	readPdfPageSize: (_view: unknown, root: unknown, page: number) =>
		new Promise<Size | null>((resolve, reject) => probe.asked.push({ root, page, answer: resolve, fail: () => reject(new Error("no page")) })),
}));
vi.mock("../inline/MobileTools", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	MobileTools: class {
		setCorner() {}
		refresh() {}
		setInking() {}
		closeInkSliders() {}
		stale() {
			return false;
		}
		destroy() {}
	},
}));

import HandwritingPlugin from "../main";
import commandsSource from "../commands/RegisterCommands.ts?raw";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { drawnBox } from "../ink/StrokeOutline";
import { clearInkClipboard, copyInk, pasteInk } from "../inline/InkClipboard";
import { inlineInk } from "../inline/InkOverlay";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";
import type { PenSample } from "../input/PointerRouter";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter, gate } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { replaceHostFor } from "../recover/ReplaceInkHost";
import { installLiveReloadPoll } from "../testUtils/LiveReloadTestHarness";
import type { PdfInkController } from "./PdfInkController";
import { PdfInkStore } from "./PdfInkStore";
import { pdfSelectionColour } from "./PdfInkTools";

const A = "Lecture A.pdf", B = "Lecture B.pdf";
const PAGE2: Size = { wPt: 600, hPt: 400 }, PAGE3: Size = { wPt: 600, hPt: 300 };
const SAID = "Handwriting: pasted 1 stroke";
const CHANGED =
	"Handwriting: the ink changed while its backup was being made. nothing was deleted. run Delete all ink again if you still want to remove it.";

function mark(id: string, x: number, y: number, page = 1): InkStroke {
	const points = [0, 5, 10].map((v) => ({ x: x + v, y: y + v, pressure: 0.5, t: v }));
	return { id, points, bbox: computeBBox(points, 2), tool: "pen", color: "#000000", width: 2, createdAt: 0, page };
}
const broughtTo = (high: number): number => {
	const b = drawnBox(mark("m", 100, 700, 2));
	return Math.round((700 + high - b.height - b.y) * 100) / 100;
};
const places = (ink: readonly InkStroke[]): string[] =>
	ink.map((s) => `p${s.page} ${Math.round(s.points[0]!.x * 100) / 100},${Math.round(s.points[0]!.y * 100) / 100}`);
const OLD = "p1 100,100";
const COPIED = "p2 100,700";
const settled = async (): Promise<void> => {
	for (let i = 0; i < 3; i++) await new Promise<void>((done) => { setImmediate(done); });
};
const copied = (...ink: InkStroke[]): void => void expect(copyInk(ink, "pdf-other", null, "pdf", "Other.pdf"), "premise: ink was copied").toBe(ink.length);
const inkOn2 = (): InkStroke => mark("src", 100, 700, 2);

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}

function fakeCanvas(parent: unknown): Record<string, unknown> {
	const ctx = new Proxy({} as Record<string, unknown>, { get: (t, p) => (p in t ? t[p as string] : () => undefined) });
	const c: Record<string, unknown> = {
		width: 300, height: 150, parentElement: parent, style: {},
		setAttribute: () => {}, getContext: () => ctx, setCssStyles: () => {}, setCssProps: () => {}, toggleClass: () => {},
		classList: { add: () => {}, remove: () => {}, contains: () => false },
		addEventListener: () => {},
		remove: () => void (c.parentElement = null),
	};
	return c;
}

class Disk extends FakeAdapter {
	holdCopy: Promise<void> | null = null;
	copyAsked = 0;
	async list(folder: string): Promise<{ files: string[]; folders: string[] }> {
		return { files: [...this.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")), folders: [] };
	}
	override async write(path: string, data: string): Promise<void> {
		if (path.includes("/trash/")) {
			this.copyAsked++;
			if (this.holdCopy) await this.holdCopy;
		}
		await super.write(path, data);
	}
}
function vault() {
	const bytes = (fill: string): Uint8Array => new TextEncoder().encode("%PDF-1.4\n" + fill.repeat(70000) + "\n%%EOF\n");
	return { disk: new Disk(), pdfs: new Map([[A, bytes("a")], [B, bytes("b")]]) };
}
type Vault = ReturnType<typeof vault>;

const mounted: PdfInkController[] = [];
type Pen = {
	penDown(s: PenSample, ev?: PointerEvent): void;
	penRaw(s: PenSample[]): void;
	penUp(ev?: PointerEvent): void;
	router: unknown;
	boundScroller: unknown;
};
interface Pane { root: HTMLElement; leaf: Leaf; c: PdfInkController; id: string }
interface Leaf { view: { containerEl: HTMLElement; file: { path: string } } }

function session(v: Vault) {
	const store = new PageStore({ vault: { adapter: v.disk } } as never);
	const pdf = new PdfInkStore();
	const read = { hold: null as Promise<void> | null };
	pdf.attachHost({
		load: async (id, options) => {
			if (read.hold) await read.hold;
			return store.load(id, options);
		},
		schedule: (id, data) => store.schedule(id, data),
		notice: () => {},
		prepareExternalAdoption: (id, outgoing) => store.prepareExternalAdoption(id, outgoing, "pdf"),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
	});
	const leaves: Leaf[] = [];
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const plugin = Object.create(HandwritingPlugin.prototype) as any;
	Object.assign(plugin, {
		app: {
			vault: {
				adapter: v.disk,
				readBinary: async (file: { path: string }) => v.pdfs.get(file.path)!.slice().buffer,
				getFileByPath: (path: string) => (v.pdfs.has(path) ? { path, extension: "pdf" } : null),
			},
			workspace: { getLeavesOfType: (type: string) => (type === "pdf" ? leaves : []) },
		},
		store, pdfStore: pdf, settings: { inkPdfColorMode: "auto", pageOwners: {}, boardOwners: [] },
		pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(), resolvingDuplicates: new Set(),
		settingsTimer: null, settingsDirty: false, settingsWriting: null, settingsWriteAgain: false,
		pollStats: { ticks: 0, hidden: 0, spaced: 0, checks: 0 },
		registerInterval: (h: number) => h,
		reloadPanesHidden: (doc: { hidden: boolean }) => doc.hidden,
	});

	async function open(path: string, inkRead = true): Promise<Pane> {
		const pageEl: Record<string, unknown> = {
			clientWidth: 600, clientHeight: 800,
			getAttribute: () => null, querySelector: () => null, querySelectorAll: () => [],
			createEl: () => fakeCanvas(pageEl), appendChild: () => {}, setCssStyles: () => {},
		};
		const scroller = {
			scrollLeft: 0, scrollTop: 0, clientWidth: 1600, clientHeight: 1200,
			classList: { add: () => {}, remove: () => {}, contains: () => false },
			querySelector: (sel: string) => (/div\.page\[data-page-number="1"\]/.test(sel) ? pageEl : null),
			addEventListener: () => {}, removeEventListener: () => {},
		};
		const win = {
			devicePixelRatio: 1, navigator: { userAgent: "test", platform: "", maxTouchPoints: 0 },
			setTimeout: () => 0, clearTimeout: () => {}, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
			getComputedStyle: () => ({ position: "relative" }), getSelection: () => null,
		};
		const root = {
			isConnected: true, ownerDocument: { defaultView: win }, addEventListener: () => {}, removeEventListener: () => {},
			classList: { add: () => {}, remove: () => {}, contains: () => false }, querySelector: () => null, contains: () => false,
		} as unknown as HTMLElement;
		probe.views.set(root, {
			scroller, scaleFactor: 1, scaleSource: "test",
			pages: [1, 2, 3].map((n) => ({ pageNumber: n, leftPx: 0, topPx: (n - 1) * 810, widthPx: 600, heightPx: 800, hasCanvas: n === 1 })),
		});
		const leaf: Leaf = { view: { containerEl: root, file: { path } } };
		leaves.push(leaf);
		plugin.syncPdfControllers();
		const c = plugin.pdfInk.get(root) as PdfInkController;
		mounted.push(c);
		const pen = c as unknown as Pen;
		pen.boundScroller = scroller;
		pen.router = { abandonActiveStroke: () => false, finishActiveStroke: () => {}, refreshRect: () => {}, dispose: () => {} };
		await vi.waitFor(() => expect(plugin.pdfIds.get(root), "premise: the pane was identified").toBeDefined());
		const id = plugin.pdfIds.get(root) as string;
		if (inkRead) await vi.waitFor(() => expect(pdf.inkReady(id), "premise: the ink was read").toBe(true));
		return { root, leaf, c, id };
	}
	async function openWithOld(path: string): Promise<Pane> {
		const pane = await open(path);
		pdf.replaceAll(pane.id, [mark("old", 100, 100)]);
		await store.flush();
		choose(pane, "old");
		return pane;
	}
	function close(pane: Pane): void {
		leaves.splice(leaves.indexOf(pane.leaf), 1);
		plugin.syncPdfControllers();
	}
	async function quit(): Promise<void> {
		const tasks: Promise<unknown>[] = [];
		plugin.flushOnQuit({ add: (run: () => Promise<unknown>) => void tasks.push(run()) });
		await Promise.all(tasks);
	}
	const ink = (id: string): string[] => places(pdf.strokes(id));
	const file = (id: string): string[] => {
		const raw = v.disk.files.get(store.path(id));
		return raw === undefined ? [] : places(parsePage(raw, id).data.strokes);
	};
	return { store, pdf, plugin, read, open, openWithOld, close, quit, ink, file };
}

function choose(pane: Pane, ...ids: string[]): void {
	pane.c.selected = ids;
	pane.c.selectionPage = 1;
	expect(pane.c.hasSelection, "premise: the frame holds ink").toBe(true);
}
function paste(pane: Pane, ...pages: number[]): Asked[] {
	const before = probe.asked.length;
	pane.c.pasteFromClipboard();
	const asked = probe.asked.slice(before);
	expect(asked.map((a) => a.page), "premise: the paste waits for these pages' sizes").toEqual(pages);
	return asked;
}
function key(pane: Pane, name: string, ctrlKey = false): boolean {
	const ev = { key: name, code: "", ctrlKey, metaKey: false, altKey: false, shiftKey: false, target: null, defaultPrevented: false, preventDefault: vi.fn(), stopPropagation: () => {} };
	pane.c.handleKeyDown(ev as unknown as KeyboardEvent);
	return ev.preventDefault.mock.calls.length > 0;
}
const undo = (pane: Pane): void => pane.c.stripExec("editor:undo");
const redo = (pane: Pane): void => pane.c.stripExec("editor:redo");
function contact(pane: Pane, points: [number, number][], ev?: Partial<PointerEvent>): void {
	const pen = pane.c as unknown as Pen;
	const at = ([x, y]: [number, number]): PenSample => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
	pen.penDown(at(points[0]!), ev as PointerEvent);
	pen.penRaw(points.slice(1).map(at));
	pen.penUp();
}
const clipboard = (): string[] => places(pasteInk(`pdf-look-${Math.random()}`, null, null));
const framed = (s: ReturnType<typeof session>, pane: Pane): string[] => places(s.pdf.strokes(pane.id).filter((k) => pane.c.selected.includes(k.id)));

beforeEach(() => {
	resetTipModeForTest();
	clearInkClipboard();
	probe.views.clear();
	probe.asked.length = 0;
	probe.said.length = 0;
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("Element", class {});
	vi.stubGlobal("ResizeObserver", NoopObserver);
	vi.stubGlobal("MutationObserver", NoopObserver);
});
afterEach(() => {
	vi.useRealTimers();
	for (const c of mounted.splice(0)) c.unmount();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("the pane goes while a pasted stroke waits for its page's size", () => {
	it("it closes: the ink is in the PDF as it was copied, saved once, and said; the size that comes later changes nothing", async () => {
		const v = vault(), s = session(v), pane = await s.openWithOld(A);
		copied(inkOn2());
		const [size] = paste(pane, 2);
		s.close(pane);
		expect(probe.said, "the paste is said").toEqual([SAID]);
		await vi.waitFor(() => expect(s.file(pane.id), "the ink file").toEqual([OLD, COPIED]));
		size!.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect([s.file(pane.id), probe.said]).toEqual([[OLD, COPIED], [SAID]]);
		const again = session(v), back = await again.open(A);
		expect([back.id, again.ink(back.id)], "opened again").toEqual([pane.id, [OLD, COPIED]]);
	});

	it("it shows another PDF: the ink is in the PDF it was pasted in, and none of it in the one shown now", async () => {
		const v = vault(), s = session(v), pane = await s.openWithOld(A);
		copied(inkOn2());
		const [size] = paste(pane, 2);
		pane.leaf.view.file = { path: B };
		s.plugin.syncPdfControllers();
		await vi.waitFor(() => expect(s.plugin.pdfIds.get(pane.root), "premise: the pane is on the other PDF").toBeDefined());
		const other = s.plugin.pdfIds.get(pane.root) as string;
		expect(other, "premise: two documents").not.toBe(pane.id);
		await vi.waitFor(() => expect(s.file(pane.id), "the ink file of the PDF it was pasted in").toEqual([OLD, COPIED]));
		size!.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect([s.file(pane.id), s.ink(other), s.file(other)]).toEqual([[OLD, COPIED], [], []]);
		undo(pane);
		expect([s.file(pane.id), s.ink(other)], "Undo on the other PDF reaches nothing of it").toEqual([[OLD, COPIED], []]);
	});

	it.each([["with old ink", [OLD, COPIED]], ["with no ink yet", [COPIED]]] as const)("the PDF changed on disk, %s: the paste goes into its new version with the rest, once", async (name, want) => {
		const v = vault(), s = session(v), pane = name === "with old ink" ? await s.openWithOld(A) : await s.open(A);
		copied(inkOn2());
		const [size] = paste(pane, 2);
		const next = v.pdfs.get(A)!.slice();
		next[100] = 121;
		v.pdfs.set(A, next);
		await s.plugin.onPdfModified(A);
		const now = s.plugin.pdfIds.get(pane.root) as string;
		expect(now, "premise: the new version has an ink file of its own").not.toBe(pane.id);
		expect(s.ink(now)).toEqual(want);
		size!.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect([s.ink(now), s.file(now)]).toEqual([want, want]);
	});

	it("cut in one PDF, pasted in another that closes, then other ink is copied: the cut ink is in the second PDF, once", async () => {
		const v = vault(), s = session(v), from = await s.open(B), into = await s.openWithOld(A);
		s.pdf.replaceAll(from.id, [mark("cut", 100, 700, 2)]);
		from.c.selected = ["cut"];
		from.c.selectionPage = 2;
		expect(from.c.cutSelection(), "premise: the ink was cut").toBe(1);
		const [size] = paste(into, 2);
		s.close(into);
		copied(mark("else", 10, 10));
		size!.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect([s.file(from.id), s.file(into.id)]).toEqual([[], [OLD, COPIED]]);
	});

	it("two pastes wait and the pane closes: both are in, in the order they were pasted, and no size adds one", async () => {
		const v = vault(), s = session(v), pane = await s.openWithOld(A);
		copied(inkOn2());
		const [first] = paste(pane, 2);
		copied(mark("src", 200, 700, 3));
		const [second] = paste(pane, 3);
		s.close(pane);
		const want = [OLD, COPIED, "p3 200,700"];
		await vi.waitFor(() => expect(s.file(pane.id)).toEqual(want));
		second!.answer(PAGE3);
		first!.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect([s.file(pane.id), probe.said]).toEqual([want, [SAID, SAID]]);
	});

	it("ink of a page the viewer has drawn and of one it has not, and the pane closes: the first is brought onto its page, the second is as copied", async () => {
		const v = vault(), s = session(v), pane = await s.openWithOld(A);
		copied(mark("one", 100, 900), inkOn2());
		const [size] = paste(pane, 2);
		s.close(pane);
		const want = [OLD, `p1 100,${broughtTo(800)}`, COPIED];
		await vi.waitFor(() => expect(s.file(pane.id)).toEqual(want));
		size!.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect([s.file(pane.id), probe.said]).toEqual([want, ["Handwriting: pasted 2 strokes"]]);
	});

	it.each(["the page cannot be read", "no answer ever comes"])("%s, and the pane closes: the ink is in the PDF once", async (what) => {
		const v = vault(), s = session(v), pane = await s.openWithOld(A);
		copied(inkOn2());
		const [size] = paste(pane, 2);
		s.close(pane);
		if (what === "the page cannot be read") size!.fail();
		await settled();
		await s.store.flush();
		expect([s.file(pane.id), probe.said]).toEqual([[OLD, COPIED], [SAID]]);
	});

	it("the PDF's own ink is still being read: the paste is saved beside it, once", async () => {
		const v = vault();
		const before = session(v), first = await before.openWithOld(A);
		before.close(first);
		const s = session(v), held = gate();
		s.read.hold = held.promise;
		const pane = await s.open(A, false);
		expect([pane.id, s.pdf.inkReady(pane.id)], "premise: the ink is not read yet").toEqual([first.id, false]);
		copied(inkOn2());
		const [size] = paste(pane, 2);
		s.close(pane);
		s.read.hold = null;
		held.release();
		await vi.waitFor(() => expect(s.file(pane.id)).toEqual([OLD, COPIED]));
		size!.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect(s.file(pane.id)).toEqual([OLD, COPIED]);
	});

	it("the PDF's last save is still being written: the paste is saved behind it, once", async () => {
		const v = vault(), s = session(v), pane = await s.openWithOld(A), held = gate();
		v.disk.writeGate = held.promise;
		s.pdf.replaceAll(pane.id, [mark("old", 100, 100), mark("next", 100, 150)]);
		const saving = s.store.flush();
		copied(inkOn2());
		const [size] = paste(pane, 2);
		s.close(pane);
		size!.answer(PAGE2);
		await settled();
		v.disk.writeGate = null;
		held.release();
		await saving;
		await vi.waitFor(() => expect(s.file(pane.id)).toEqual([OLD, "p1 100,150", COPIED]));
		await s.store.flush();
		expect(s.file(pane.id)).toEqual([OLD, "p1 100,150", COPIED]);
	});

	it("a second pane shows the same PDF: it is told, and holds the ink once", async () => {
		const v = vault(), s = session(v), pane = await s.openWithOld(A), peer = await s.open(A);
		expect(peer.id, "premise: one document").toBe(pane.id);
		copied(inkOn2());
		const [size] = paste(pane, 2);
		const told = vi.spyOn(peer.c, "refresh");
		s.close(pane);
		expect([told.mock.calls.length > 0, places(peer.c.allStrokes())]).toEqual([true, [OLD, COPIED]]);
		size!.answer(PAGE2);
		await settled();
		undo(peer);
		await s.store.flush();
		expect([s.ink(peer.id), s.file(peer.id)]).toEqual([[OLD, COPIED], [OLD, COPIED]]);
	});
});

describe("the PDF changed on disk while the pen is down, and ink is pasted in that stroke", () => {
	const WROTE = "p1 300,300";
	async function changedUnderPen(v: Vault, s: ReturnType<typeof session>, pane: Pane): Promise<Asked> {
		const pen = pane.c as unknown as Pen;
		const at = (n: number): PenSample => ({ x: n, y: n, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
		copied(inkOn2());
		pen.penDown(at(300));
		pen.penRaw([at(340), at(380)]);
		const [size] = paste(pane, 2);
		const next = v.pdfs.get(A)!.slice();
		next[100] = 121;
		v.pdfs.set(A, next);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		await s.plugin.onPdfModified(A);
		expect([pane.c.idle, s.plugin.pdfIds.get(pane.root), s.ink(pane.id)], "premise: the pen is down, the pane keeps its ink file, the paste waits").toEqual([false, pane.id, [OLD]]);
		pen.penUp();
		return size!;
	}
	async function lookAgain(): Promise<void> {
		await vi.advanceTimersByTimeAsync(1_000);
		vi.useRealTimers();
	}
	async function newVersion(s: ReturnType<typeof session>, pane: Pane, want: string[]): Promise<string> {
		await vi.waitFor(() => expect(s.plugin.pdfIds.get(pane.root), "the pane was identified again").toBeDefined());
		const now = s.plugin.pdfIds.get(pane.root) as string;
		expect(now, "premise: the new version has an ink file of its own").not.toBe(pane.id);
		await vi.waitFor(() => expect(s.ink(now)).toEqual(want));
		return now;
	}

	it("the size comes once the pane is on the new version: the paste is in that version with the rest, once", async () => {
		const v = vault(), s = session(v), pane = await s.openWithOld(A), size = await changedUnderPen(v, s, pane);
		await lookAgain();
		const want = [OLD, WROTE, COPIED], now = await newVersion(s, pane, want);
		size.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect([s.ink(now), s.file(now), s.file(pane.id)], "the new version, and the old one's own file").toEqual([want, want, want]);
	});

	it("the size comes before the pane is looked at again: the paste is brought onto its page, and is in the new version once", async () => {
		const v = vault(), s = session(v), pane = await s.openWithOld(A), size = await changedUnderPen(v, s, pane);
		size.answer(PAGE2);
		await settled();
		await lookAgain();
		const want = [OLD, WROTE, `p2 100,${broughtTo(400)}`], now = await newVersion(s, pane, want);
		await s.store.flush();
		expect([s.ink(now), s.file(now)]).toEqual([want, want]);
	});

	it("the pane closes instead: the paste is in the ink the PDF had, and in the new version once it is opened", async () => {
		const v = vault(), s = session(v), pane = await s.openWithOld(A), size = await changedUnderPen(v, s, pane);
		s.close(pane);
		await lookAgain();
		size.answer(PAGE2);
		await settled();
		await s.store.flush();
		const want = [OLD, WROTE, COPIED];
		expect(s.file(pane.id)).toEqual(want);
		const back = await s.open(A), now = await newVersion(s, { ...back, id: pane.id }, want);
		await s.store.flush();
		expect([s.ink(now), s.file(now)]).toEqual([want, want]);
	});

	it("a second pane at rest went to the new version first: the paste follows it there, once", async () => {
		const v = vault(), s = session(v), pane = await s.openWithOld(A), peer = await s.open(A), size = await changedUnderPen(v, s, pane);
		const now = await newVersion(s, peer, [OLD]);
		await lookAgain();
		const want = [OLD, WROTE, COPIED];
		expect(await newVersion(s, pane, want), "one new version for both").toBe(now);
		size.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect([s.ink(now), s.file(now)]).toEqual([want, want]);
	});
});

describe("the app goes while a pasted stroke waits for its page's size", () => {
	async function cutAndPasted(v: Vault) {
		const s = session(v), from = await s.open(B), into = await s.openWithOld(A);
		s.pdf.replaceAll(from.id, [mark("cut", 100, 700, 2)]);
		await s.store.flush();
		from.c.selected = ["cut"];
		from.c.selectionPage = 2;
		expect(from.c.cutSelection(), "premise: the ink was cut").toBe(1);
		const [size] = paste(into, 2);
		return { s, from, into, size: size! };
	}

	it("it quits: started again, the cut ink is in the PDF it was pasted in, once", async () => {
		const v = vault(), { s, from, into } = await cutAndPasted(v);
		await s.quit();
		const next = session(v), a = await next.open(A), b = await next.open(B);
		expect([a.id, b.id], "premise: the same two PDFs").toEqual([into.id, from.id]);
		expect([next.ink(a.id), next.ink(b.id)]).toEqual([[OLD, COPIED], []]);
	});

	it("it is hidden and comes back: the ink was saved at the hide, and the size that comes after adds nothing", async () => {
		const v = vault(), { s, from, into, size } = await cutAndPasted(v);
		s.plugin.flushOnHide();
		await vi.waitFor(() => expect(s.file(into.id), "saved at the hide").toEqual([OLD, COPIED]));
		size.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect([s.ink(into.id), s.file(into.id), s.file(from.id), probe.said]).toEqual([[OLD, COPIED], [OLD, COPIED], [], [SAID]]);
		undo(into);
		expect(s.ink(into.id), "one step for Undo").toEqual([OLD]);
	});

	it("it is hidden with old ink framed and comes back: the frame is around the pasted ink, and Del takes that, not the old ink", async () => {
		const v = vault(), { s, into, size } = await cutAndPasted(v);
		s.plugin.flushOnHide();
		expect(framed(s, into)).toEqual([COPIED]);
		expect(key(into, "Delete"), "the key was taken").toBe(true);
		size.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect([s.ink(into.id), s.file(into.id)]).toEqual([[OLD], [OLD]]);
	});

	it("a pane that fails at the hide stops neither the other pane's ink nor the save", async () => {
		const v = vault(), s = session(v), bad = await s.openWithOld(B), pane = await s.openWithOld(A);
		vi.spyOn(console, "error").mockImplementation(() => {});
		copied(inkOn2());
		paste(bad, 2);
		paste(pane, 2);
		vi.spyOn(bad.c, "emit").mockImplementation(() => { throw new Error("broken"); });
		s.plugin.flushOnHide();
		await vi.waitFor(() => expect(s.file(pane.id)).toEqual([OLD, COPIED]));
	});
});

describe("a key or a command while a pasted stroke waits for its page's size: it means the pasted ink", () => {
	const setup = async () => {
		const s = session(vault()), pane = await s.openWithOld(A);
		copied(inkOn2());
		const [size] = paste(pane, 2);
		return { s, pane, size: size! };
	};
	const late = async (s: ReturnType<typeof session>, pane: Pane, size: Asked, want: string[]): Promise<void> => {
		size.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect([s.ink(pane.id), s.file(pane.id)], "after the size came").toEqual([want, want]);
	};

	it.each(["Delete", "Backspace", "the command"])("%s takes the pasted ink and leaves the ink framed before; Undo brings it back, and once more takes the paste back", async (by) => {
		const { s, pane, size } = await setup();
		if (by === "the command") pane.c.stripExec("handwriting:delete-selected-ink");
		else expect(key(pane, by), "the key was taken").toBe(true);
		expect(s.ink(pane.id), "the ink framed before was taken").toEqual([OLD]);
		undo(pane);
		expect(s.ink(pane.id)).toEqual([OLD, COPIED]);
		undo(pane);
		expect(s.ink(pane.id)).toEqual([OLD]);
		redo(pane);
		redo(pane);
		expect(s.ink(pane.id)).toEqual([OLD]);
		await late(s, pane, size, [OLD]);
	});

	it("Del with nothing framed before takes the pasted ink", async () => {
		const { s, pane, size } = await setup();
		pane.c.clearSelection();
		expect(key(pane, "Delete"), "the key was taken").toBe(true);
		expect(s.ink(pane.id)).toEqual([OLD]);
		await late(s, pane, size, [OLD]);
	});

	it.each(["the key", "the command"])("Cut by %s takes the pasted ink", async (by) => {
		const { s, pane, size } = await setup();
		if (by === "the key") expect(key(pane, "x", true)).toBe(true);
		else pane.c.stripExec("handwriting:cut-selected-ink");
		expect([s.ink(pane.id), clipboard()]).toEqual([[OLD], [COPIED]]);
		undo(pane);
		expect(s.ink(pane.id)).toEqual([OLD, COPIED]);
		await late(s, pane, size, [OLD, COPIED]);
	});

	it.each(["the key", "the command"])("Copy by %s takes the pasted ink", async (by) => {
		const { s, pane, size } = await setup();
		if (by === "the key") expect(key(pane, "c", true)).toBe(true);
		else pane.c.stripExec("handwriting:copy-selected-ink");
		expect([s.ink(pane.id), framed(s, pane), clipboard()]).toEqual([[OLD, COPIED], [COPIED], [COPIED]]);
		await late(s, pane, size, [OLD, COPIED]);
	});

	it.each([["x", [OLD]], ["c", [OLD, COPIED]]] as const)("Ctrl+%s with nothing framed before takes the pasted ink", async (name, left) => {
		const { s, pane, size } = await setup();
		pane.c.clearSelection();
		expect(key(pane, name, true), "the key was taken").toBe(true);
		expect([s.ink(pane.id), clipboard()]).toEqual([left, [COPIED]]);
		await late(s, pane, size, [...left]);
	});

	it("Ctrl+C with text of the PDF chosen is the viewer's: the paste goes on waiting", async () => {
		const { s, pane, size } = await setup();
		vi.spyOn(pane.c, "textSelectionLive").mockReturnValue(true);
		expect(key(pane, "c", true), "the key was taken").toBe(false);
		expect(s.ink(pane.id)).toEqual([OLD]);
		await late(s, pane, size, [OLD, `p2 100,${broughtTo(400)}`]);
	});

	it("a colour for the framed ink colours the pasted ink", async () => {
		const { s, pane, size } = await setup();
		expect(pdfSelectionColour(pane.c).recolourSelected!("pen", "#ff0000")).toBe(true);
		const colours = (): string[] => s.pdf.strokes(pane.id).map((k) => k.color);
		expect([s.ink(pane.id), colours()]).toEqual([[OLD, COPIED], ["#000000", "#ff0000"]]);
		undo(pane);
		expect(colours()).toEqual(["#000000", "#000000"]);
		await late(s, pane, size, [OLD, COPIED]);
	});

	it.each(["the key", "the button"])("Undo by %s takes the paste back, Redo brings it once, and the size adds nothing", async (by) => {
		const { s, pane, size } = await setup();
		if (by === "the key") expect(key(pane, "z", true), "the key was taken").toBe(true);
		else undo(pane);
		expect([s.ink(pane.id), probe.said]).toEqual([[OLD], [SAID]]);
		redo(pane);
		expect(s.ink(pane.id)).toEqual([OLD, COPIED]);
		await late(s, pane, size, [OLD, COPIED]);
		undo(pane);
		expect(s.ink(pane.id)).toEqual([OLD]);
	});

	it("Redo after an Undo from before the paste: the paste is a new step, so there is nothing to bring", async () => {
		const s = session(vault()), pane = await s.open(A);
		contact(pane, [[100, 100], [140, 140], [180, 180]]);
		undo(pane);
		copied(inkOn2());
		const [size] = paste(pane, 2);
		redo(pane);
		expect(s.ink(pane.id)).toEqual([COPIED]);
		await late(s, pane, size!, [COPIED]);
	});
});

describe("a contact while a pasted stroke waits for its page's size: the paste is in before it, and the frame is never moved to it", () => {
	const setup = async () => {
		const s = session(vault()), pane = await s.openWithOld(A);
		copied(mark("over", 100, 100), inkOn2());
		const [size] = paste(pane, 2);
		return { s, pane, size: size!, pasted: [OLD, COPIED] };
	};

	it("the pen writes: Undo takes the stroke first, then the paste; Redo brings them back so", async () => {
		const { s, pane, size, pasted } = await setup();
		contact(pane, [[300, 300], [340, 340], [380, 380]]);
		const all = [OLD, ...pasted, "p1 300,300"];
		expect([s.ink(pane.id), pane.c.selected, probe.said]).toEqual([all, [], ["Handwriting: pasted 2 strokes"]]);
		size.answer(PAGE2);
		await settled();
		expect(s.ink(pane.id), "after the size came").toEqual(all);
		undo(pane);
		expect(s.ink(pane.id)).toEqual([OLD, ...pasted]);
		undo(pane);
		expect(s.ink(pane.id)).toEqual([OLD]);
		redo(pane);
		redo(pane);
		expect(s.ink(pane.id)).toEqual(all);
	});

	it("a drag on the frame moves the framed ink, and never the ink that has just come in on the same place", async () => {
		const { s, pane, size, pasted } = await setup();
		contact(pane, [[105, 105], [125, 125], [145, 145]]);
		expect([s.ink(pane.id), pane.c.selected]).toEqual([["p1 140,140", ...pasted], ["old"]]);
		undo(pane);
		expect(s.ink(pane.id)).toEqual([OLD, ...pasted]);
		undo(pane);
		size.answer(PAGE2);
		await settled();
		expect(s.ink(pane.id)).toEqual([OLD]);
	});

	it("an eraser: Undo brings back what it took, then takes the paste", async () => {
		const { s, pane, size, pasted } = await setup();
		contact(pane, [[90, 90], [105, 105], [120, 120]], { buttons: 32, button: 5 });
		expect(s.ink(pane.id).includes(COPIED), "the pasted ink on page 2 is in").toBe(true);
		expect(s.ink(pane.id), "premise: the eraser took ink").not.toEqual([OLD, ...pasted]);
		undo(pane);
		expect(s.ink(pane.id)).toEqual([OLD, ...pasted]);
		undo(pane);
		size.answer(PAGE2);
		await settled();
		expect(s.ink(pane.id)).toEqual([OLD]);
	});

	it("a new lasso is drawn around ink that is in: it can take the pasted ink", async () => {
		const { s, pane, size, pasted } = await setup();
		pane.c.clearSelection();
		setTipMode("lasso");
		contact(pane, [[60, 60], [160, 60], [160, 160], [60, 160], [60, 60]]);
		expect([s.ink(pane.id), framed(s, pane)]).toEqual([[OLD, ...pasted], [OLD, OLD]]);
		size.answer(PAGE2);
		await settled();
		expect([s.ink(pane.id), framed(s, pane)], "after the size came").toEqual([[OLD, ...pasted], [OLD, OLD]]);
	});

	it("a contact that is refused leaves the paste waiting", async () => {
		const { s, pane, size } = await setup();
		vi.spyOn(pane.c, "viewTurn").mockReturnValue(90);
		contact(pane, [[300, 300], [340, 340]]);
		expect(s.ink(pane.id)).toEqual([OLD]);
		size.answer(PAGE2);
		await settled();
		expect(s.ink(pane.id)).toEqual([OLD, OLD, `p2 100,${broughtTo(400)}`]);
	});
});

describe("two pastes in one pane", () => {
	it("the second one's size comes first: the first goes in before it, as it was copied, and its own size adds nothing", async () => {
		const s = session(vault()), pane = await s.openWithOld(A);
		copied(inkOn2());
		const [first] = paste(pane, 2);
		copied(mark("src", 200, 700, 3));
		const [second] = paste(pane, 3);
		second!.answer(PAGE3);
		await settled();
		const want = [OLD, COPIED, `p3 200,${broughtTo(300)}`];
		expect(s.ink(pane.id)).toEqual(want);
		first!.answer(PAGE2);
		await settled();
		expect([s.ink(pane.id), framed(s, pane)]).toEqual([want, [want[2]]]);
		undo(pane);
		expect(s.ink(pane.id), "the last paste is the first step back").toEqual([OLD, COPIED]);
		undo(pane);
		expect(s.ink(pane.id)).toEqual([OLD]);
	});

	it("their sizes come in their order: each is brought onto its page", async () => {
		const s = session(vault()), pane = await s.openWithOld(A);
		copied(inkOn2());
		const [first] = paste(pane, 2);
		copied(mark("src", 200, 700, 3));
		const [second] = paste(pane, 3);
		first!.answer(PAGE2);
		await settled();
		expect(s.ink(pane.id), "the second one still waits").toEqual([OLD, `p2 100,${broughtTo(400)}`]);
		second!.answer(PAGE3);
		await settled();
		expect(s.ink(pane.id)).toEqual([OLD, `p2 100,${broughtTo(400)}`, `p3 200,${broughtTo(300)}`]);
	});

	it("the second one is for a page whose size is known: the first goes in before it", async () => {
		const s = session(vault()), pane = await s.openWithOld(A);
		copied(inkOn2());
		const [first] = paste(pane, 2);
		copied(mark("src", 200, 300));
		paste(pane);
		const want = [OLD, COPIED, "p1 200,300"];
		expect([s.ink(pane.id), framed(s, pane)]).toEqual([want, ["p1 200,300"]]);
		first!.answer(PAGE2);
		await settled();
		expect([s.ink(pane.id), probe.said]).toEqual([want, [SAID, SAID]]);
	});
});

describe("a size that never comes holds nothing up", () => {
	const waiting = async (path = A) => {
		const v = vault(), s = session(v), pane = await s.openWithOld(path);
		copied(inkOn2());
		paste(pane, 2);
		expect([pane.c.idle, s.ink(pane.id)], "the pane is at rest while the paste waits").toEqual([true, [OLD]]);
		return { v, s, pane };
	};

	it("Del all takes the paste with the rest, and the safety copy holds both", async () => {
		const { v, s, pane } = await waiting();
		await s.plugin.deleteAllPdfInk(pane.id);
		await s.store.flush();
		expect([s.ink(pane.id), s.file(pane.id)]).toEqual([[], []]);
		const kept = [...v.disk.files.keys()].filter((p) => p.includes("/trash/"));
		expect(kept.map((p) => places(parsePage(v.disk.files.get(p)!, pane.id).data.strokes))).toEqual([[OLD, COPIED]]);
		probe.asked[0]!.answer(PAGE2);
		await settled();
		expect(s.ink(pane.id), "after a size came all the same").toEqual([]);
	});

	it("a paste begun while Del all makes its safety copy: nothing is taken, in the words it has for changed ink, and the paste is in", async () => {
		const v = vault(), s = session(v), pane = await s.openWithOld(A), held = gate();
		v.disk.holdCopy = held.promise;
		const running = s.plugin.deleteAllPdfInk(pane.id) as Promise<void>;
		await vi.waitFor(() => expect(v.disk.copyAsked, "premise: the copy is being made").toBe(1));
		copied(inkOn2());
		const [size] = paste(pane, 2);
		held.release();
		await running;
		size!.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect([s.ink(pane.id), s.file(pane.id), probe.said]).toEqual([[OLD, COPIED], [OLD, COPIED], [SAID, CHANGED]]);
	});

	it("another version put in place of this PDF's ink finds the paste there, and so is not put over it", async () => {
		const v = vault(), s = session(v), pane = await s.open(A);
		copied(inkOn2());
		const [size] = paste(pane, 2);
		const host = replaceHostFor(s.plugin, {} as never);
		expect(host.noteHasMemoryInk!(pane.id), "premise: this PDF has no ink").toBe(false);
		await host.endGestures(pane.id);
		expect([host.noteHasMemoryInk!(pane.id), s.ink(pane.id)]).toEqual([true, [COPIED]]);
		size!.answer(PAGE2);
		await settled();
		expect(s.ink(pane.id)).toEqual([COPIED]);
	});

	it("a paste begun once another version is on its way into this PDF: it waits, and comes in beside that version, once", async () => {
		const v = vault(), s = session(v), pane = await s.open(A);
		const host = replaceHostFor(s.plugin, {} as never);
		await host.endGestures(pane.id);
		copied(inkOn2());
		const [size] = paste(pane, 2);
		await host.restoreOpen!(pane.id, { ...emptyPage(pane.id), surface: "pdf", strokes: [mark("chosen", 50, 60)] } as PageData);
		expect(s.ink(pane.id), "the chosen version alone").toEqual(["p1 50,60"]);
		size!.answer(PAGE2);
		await settled();
		s.close(pane);
		await s.store.flush();
		expect(s.file(pane.id)).toEqual(["p1 50,60", `p2 100,${broughtTo(400)}`]);
	});

	it("another device's save comes in, and the paste is laid beside it when the pane closes", async () => {
		const { v, s, pane } = await waiting();
		let fire!: () => void;
		let pending: Promise<void> = Promise.resolve();
		installLiveReloadPoll.call(
			s.plugin, { setInterval(fn: () => void) { fire = fn; return 1; } }, { hidden: false }, (work: Promise<void>) => { pending = work; },
			() => [], {}, () => {}, () => {}, () => null, async () => false, { error: () => {} }, () => null
		);
		const path = s.store.path(pane.id), page = parsePage(v.disk.files.get(path)!, pane.id).data;
		v.disk.externalWrite(path, serializePage({ ...page, strokes: [...page.strokes, mark("there", 100, 150)] }));
		for (let i = 0; i < 10 && s.ink(pane.id).length < 2; i++) {
			fire();
			await pending;
		}
		expect(s.ink(pane.id), "the other device's stroke is here").toEqual([OLD, "p1 100,150"]);
		s.close(pane);
		await s.store.flush();
		expect(s.file(pane.id)).toEqual([OLD, "p1 100,150", COPIED]);
	});

	it("a second pane on the PDF draws and takes it back", async () => {
		const { s, pane } = await waiting();
		const peer = await s.open(A);
		contact(peer, [[300, 300], [340, 340], [380, 380]]);
		expect(s.ink(pane.id)).toEqual([OLD, "p1 300,300"]);
		undo(peer);
		expect(s.ink(pane.id)).toEqual([OLD]);
		s.close(pane);
		expect(s.ink(peer.id)).toEqual([OLD, COPIED]);
	});
});

describe("the conflicts window", () => {
	function conflictsHost(plugin: unknown): { restoreOpen(id: string, page: PageData): Promise<boolean> } {
		const source = commandsSource.replace(/\r\n/g, "\n");
		const at = source.indexOf("const host: ForkHost = forkHostFor({");
		const end = source.indexOf("runDetached(\n\t\t\t\t\t(async () => {\n\t\t\t\t\t\tfor (const folder of this.store.inkFolders()) await refreshForks(host, folder);", at);
		expect([at > 0, end > at], "premise: the host stands where it stood").toEqual([true, true]);
		const js = transformSync(`${source.slice(at, end)}\nreturn host;`, { loader: "ts" }).code.replace(/\bthis\b/g, "self");
		return new Function("self", "forkHostFor", "inlineInk", "inkExternallyReloaded", "slidesDeckHolds", js)(plugin, (from: unknown) => from, inlineInk, () => {}, () => false);
	}

	it("a version chosen while a paste waits: the paste goes on waiting and comes in beside that version, once, on its page", async () => {
		const s = session(vault()), pane = await s.openWithOld(A);
		s.plugin.installId = () => "here";
		copied(inkOn2());
		const [size] = paste(pane, 2);
		await conflictsHost(s.plugin).restoreOpen(pane.id, { ...emptyPage(pane.id), surface: "pdf", strokes: [mark("chosen", 50, 60)] } as PageData);
		expect(s.ink(pane.id), "the chosen version alone").toEqual(["p1 50,60"]);
		size!.answer(PAGE2);
		await settled();
		await s.store.flush();
		const want = ["p1 50,60", `p2 100,${broughtTo(400)}`];
		expect([s.plugin.pdfIds.get(pane.root), s.ink(pane.id), s.file(pane.id)]).toEqual([pane.id, want, want]);
		s.close(pane);
		await settled();
		await s.store.flush();
		expect(s.file(pane.id), "after the pane closed").toEqual(want);
	});

	it("a version chosen while a paste waits, and the pane closes before the size comes: the paste is beside that version, once", async () => {
		const s = session(vault()), pane = await s.openWithOld(A);
		s.plugin.installId = () => "here";
		copied(inkOn2());
		const [size] = paste(pane, 2);
		await conflictsHost(s.plugin).restoreOpen(pane.id, { ...emptyPage(pane.id), surface: "pdf", strokes: [mark("chosen", 50, 60)] } as PageData);
		s.close(pane);
		size!.answer(PAGE2);
		await settled();
		await s.store.flush();
		expect(s.file(pane.id)).toEqual(["p1 50,60", COPIED]);
	});
});

describe("control: nothing comes in the wait", () => {
	it("the paste waits for the size and is brought onto its page by its own numbers, to the last bit, framed and said", async () => {
		const s = session(vault()), pane = await s.openWithOld(A), src = mark("src", 100.123, 700.456, 2);
		copied(src);
		const [size] = paste(pane, 2);
		expect([s.ink(pane.id), pane.c.selected, probe.said], "while it waits").toEqual([[OLD], ["old"], []]);
		size!.answer(PAGE2);
		await settled();
		const b = drawnBox(src), dy = PAGE2.hPt - b.height - b.y, got = s.pdf.strokes(pane.id)[1]!;
		expect(got.points.map((p) => [p.x, p.y])).toEqual(src.points.map((p) => [p.x, p.y + dy]));
		expect([pane.c.selected, pane.c.selectionPage, probe.said]).toEqual([[got.id], 2, [SAID]]);
		undo(pane);
		expect(s.ink(pane.id), "one step for Undo").toEqual([OLD]);
	});

	it("a page whose size is known takes the paste at once, to the last bit", async () => {
		const s = session(vault()), pane = await s.openWithOld(A), src = mark("src", 100.123, 300.456);
		copied(src);
		paste(pane);
		const got = s.pdf.strokes(pane.id)[1]!;
		expect(got.points.map((p) => [p.x, p.y])).toEqual(src.points.map((p) => [p.x, p.y]));
		expect([pane.c.selected, probe.said]).toEqual([[got.id], [SAID]]);
	});
});
