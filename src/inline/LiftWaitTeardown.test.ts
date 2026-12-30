import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fedTimestamps, harness, installFakeWindow, penEvent } from "../../test/routerHarness";
import { blockLayout } from "../blocks/BlockEmbed";
import { listBlock } from "../blocks/BlockHits";
import { bindBlockPermission, liveBlockPage, setBlockSaves } from "../blocks/BlockInkSession";
import type { PenSample } from "../input/PointerRouter";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { inkEffect } from "./InkHistory";
import { inlineInk } from "./InkOverlay";
import type { InlinePenRouter } from "./InlinePenRouter";
import { mountOverlay, RigWin, type MountedOverlay } from "./mountRig.test.util";
import { noteCameras, setNoteCameraStore } from "./NoteCamera";

let clock = 0;

describe("the router ends a waiting lift on request", () => {
	let uninstallWindow: () => void = () => {};
	let h: ReturnType<typeof harness>;
	beforeAll(() => {
		uninstallWindow = installFakeWindow();
	});
	afterAll(() => {
		uninstallWindow();
	});
	type WinAdd = (type: string, fn: (ev: Event) => void, opts?: unknown) => void;
	let winAll: Array<{ type: string; fn: (ev: Event) => void }>;
	let addWas: WinAdd;
	beforeEach(() => {
		const w = window as unknown as { addEventListener: WinAdd };
		addWas = w.addEventListener;
		winAll = [];
		w.addEventListener = (type, fn, opts) => {
			winAll.push({ type, fn });
			addWas(type, fn, opts);
		};
		h = harness();
		clock = 0;
		vi.spyOn(performance, "now").mockImplementation(() => clock);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	});
	afterEach(() => {
		(window as unknown as { addEventListener: WinAdd }).addEventListener = addWas;
		vi.useRealTimers();
		vi.restoreAllMocks();
	});
	const fireWindow = (ev: PointerEvent) => {
		for (const l of winAll.filter((w) => w.type === ev.type)) l.fn(ev);
	};
	const at = (t: number, ev: PointerEvent) => {
		clock = t;
		h.fire(ev);
	};
	const rawLift = (contactTs: number, liftTs: number) =>
		penEvent("pointerrawupdate", liftTs, {
			pressure: 0,
			buttons: 0,
			coalescedSamples: [
				{ t: contactTs, x: 100, y: 100, pressure: 0.4 },
				{ t: liftTs, x: 100, y: 100, pressure: 0 },
			],
		});

	it("a dot in the wait ends once with its points, and the wait's timer does nothing after", () => {
		at(1000, penEvent("pointerdown", 1000));
		at(1012, rawLift(1004, 1012));
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }, "premise: the lift waits").toEqual({ fed: [], ups: 0 });
		expect(h.router.settleHeldLift("test"), "a waiting lift reported no end").toBe(true);
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }).toEqual({ fed: [1004], ups: 1 });
		vi.advanceTimersByTime(200);
		expect(h.router.settleHeldLift("test"), "a second end reported a stroke").toBe(false);
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups, abandons: h.rec.abandons }).toEqual({ fed: [1004], ups: 1, abandons: 0 });
	});

	it("a pointerdown anywhere in the window in the wait ends the dot with its points, and the tap and its click go on", () => {
		at(1000, penEvent("pointerdown", 1000));
		at(1012, rawLift(1004, 1012));
		const outside = { nodeType: 1, id: "file list" };
		const tap = Object.assign(penEvent("pointerdown", 1050, { pointerType: "mouse", x: 900, y: 40 }), {
			target: outside,
			preventDefault: vi.fn(),
			stopPropagation: vi.fn(),
			stopImmediatePropagation: vi.fn(),
		});
		clock = 1050;
		fireWindow(tap);
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }, "the tap left the dot waiting").toEqual({ fed: [1004], ups: 1 });
		const click = Object.assign(penEvent("click", 1120, { pointerType: "mouse", x: 900, y: 40 }), {
			target: outside,
			preventDefault: vi.fn(),
			stopPropagation: vi.fn(),
			stopImmediatePropagation: vi.fn(),
		});
		clock = 1120;
		fireWindow(click);
		const eaten = (ev: typeof tap) => [ev.preventDefault, ev.stopPropagation, ev.stopImmediatePropagation].map((f) => f.mock.calls.length);
		expect({ tap: eaten(tap), click: eaten(click) }, "the tap or its click was eaten").toEqual({ tap: [0, 0, 0], click: [0, 0, 0] });
	});

	it("with the pen still down nothing ends", () => {
		at(1000, penEvent("pointerdown", 1000));
		at(1010, penEvent("pointerrawupdate", 1008, { coalesced: [1004, 1008] }));
		const fed = fedTimestamps(h.rec.rawCalls);
		expect(h.router.settleHeldLift("test")).toBe(false);
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups, abandons: h.rec.abandons }).toEqual({ fed, ups: 0, abandons: 0 });
	});

	it("with nothing live nothing ends", () => {
		expect(h.router.settleHeldLift("test")).toBe(false);
		expect(h.rec.ups).toBe(0);
	});
});

const PATH = "lift-wait.md";
const OTHER = "lift-wait-other.md";
const BLOCK_1 = "11111111-2222-3333-4444-555555555555.block1";
const LEFT = 100;
const TOP = 200;
const LAYOUT = blockLayout({ width: 300, height: 72 }, 600, 24, 2)!;
const U = { transactions: [], docChanged: false, geometryChanged: false, viewportChanged: false, selectionSet: false, focusChanged: false, heightChanged: false };

const inBlock = (x: number, y: number) => ({ x: LEFT + x * LAYOUT.cam.zoom, y: TOP + y * LAYOUT.cam.zoom });
const ON_NOTE = { x: 400, y: 450 };

function blockPage(): PageData {
	const page = emptyPage(BLOCK_1);
	page.surface = "block";
	page.blockBox = { width: 300, height: 72 };
	return page;
}

describe("a view closed or a note switched in the wait keeps the stroke", () => {
	let saved: Array<{ pageId: string; data: PageData }>;
	let mounted: MountedOverlay[];
	let unlist: Array<() => void>;
	let winListeners: Array<{ win: RigWin; type: string; fn: (ev: Event) => void }>;
	beforeEach(() => {
		clock = 0;
		vi.spyOn(performance, "now").mockImplementation(() => clock);
		winListeners = [];
		vi.spyOn(RigWin.prototype, "addEventListener").mockImplementation(function (this: RigWin, ...args: unknown[]) {
			const [type, fn] = args;
			if (typeof fn === "function") winListeners.push({ win: this, type: String(type), fn: fn as (ev: Event) => void });
		});
		vi.spyOn(RigWin.prototype, "removeEventListener").mockImplementation(function (this: RigWin, ...args: unknown[]) {
			const [type, fn] = args;
			winListeners = winListeners.filter((l) => !(l.win === this && l.type === type && l.fn === fn));
		});
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		mounted = [];
		unlist = [];
		freshBlockSession();
		setNoteCameraStore({ load: () => null, save: () => {} });
		inlineInk.applyRemove(PATH, inlineInk.strokes(PATH).map((s) => s.id));
	});
	afterEach(() => {
		for (const off of unlist) off();
		for (const m of mounted) if (m.o.container) m.destroy();
		setBlockSaves(null);
		noteCameras.clear();
		inlineInk.applyRemove(PATH, inlineInk.strokes(PATH).map((s) => s.id));
		inlineInk.applyRemove(OTHER, inlineInk.strokes(OTHER).map((s) => s.id));
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	function freshBlockSession(): void {
		setBlockSaves(null);
		saved = [];
		setBlockSaves({ schedule: (pageId, data) => void saved.push({ pageId, data }) });
		bindBlockPermission(() => true);
	}

	function blockSteps(m: MountedOverlay): unknown[] {
		return m.dispatched.filter((spec) => {
			const effects = (spec as { effects?: unknown }).effects;
			const list = Array.isArray(effects) ? effects : effects === undefined ? [] : [effects];
			return list.some((e) => (e as { is?: (t: unknown) => boolean }).is?.(inkEffect) && (e as { value: { path?: string } }).value.path === BLOCK_1);
		});
	}

	function open(unload?: (file: unknown) => unknown): { m: MountedOverlay; router: InlinePenRouter } {
		const m = mountOverlay(PATH, { unload });
		mounted.push(m);
		const view = m.o.view as Record<string, unknown>;
		view.requestMeasure = () => {};
		const wrap = {
			isConnected: true,
			getBoundingClientRect: () => ({ left: LEFT, top: TOP, right: LEFT + LAYOUT.cssWidth, bottom: TOP + LAYOUT.cssHeight }),
		} as unknown as HTMLElement;
		const base = blockPage();
		unlist.push(
			listBlock(view as never, {
				wrap,
				pageId: BLOCK_1,
				layout: () => LAYOUT,
				pen: { page: () => liveBlockPage(BLOCK_1) ?? base, fontZoom: () => 2, dpr: () => 1, wet: () => null },
			})
		);
		const router = m.o.router as InlinePenRouter | null;
		if (!router) throw new Error("the mount built no router");
		return { m, router };
	}

	function dot(router: InlinePenRouter, p: { x: number; y: number }): void {
		clock = 1000;
		router.pointerDown(penEvent("pointerdown", 1000, p));
		clock = 1012;
		router.pointerRawUpdate(
			penEvent("pointerrawupdate", 1012, {
				...p,
				pressure: 0,
				buttons: 0,
				coalescedSamples: [
					{ t: 1004, ...p, pressure: 0.4 },
					{ t: 1012, ...p, pressure: 0 },
				],
			})
		);
	}

	function penStillDown(router: InlinePenRouter, p: { x: number; y: number }): void {
		clock = 1000;
		router.pointerDown(penEvent("pointerdown", 1000, p));
		clock = 1010;
		router.pointerRawUpdate(penEvent("pointerrawupdate", 1008, { ...p, coalesced: [1004, 1008] }));
	}

	function switchTo(m: MountedOverlay, path: string): void {
		const view = m.o.view as { state: Record<string, unknown> };
		const info = { file: { path }, editor: {} };
		view.state = { ...view.state, field: () => info };
		(m.o as { update(u: unknown): void }).update(U);
	}

	function blockOnReopen(): PageData["strokes"] {
		const last = saved.filter((s) => s.pageId === BLOCK_1).at(-1);
		return last ? parsePage(serializePage(last.data), BLOCK_1).data.strokes : [];
	}

	const pointsOf = (strokes: Readonly<PageData["strokes"]>) => strokes.map((s) => s.points.map((q) => [q.x, q.y]));

	function blockDotKeptByTheWait(): number[][][] {
		const { router } = open();
		dot(router, inBlock(30, 20));
		vi.advanceTimersByTime(200);
		const kept = pointsOf(blockOnReopen());
		freshBlockSession();
		return kept;
	}

	it("control: the wait runs out and the block keeps the dot", () => {
		const kept = blockDotKeptByTheWait();
		expect(kept, "the wait running out lost the dot").toHaveLength(1);
		expect(kept[0]!.length, "the dot has no points").toBeGreaterThan(0);
	});

	it("a block dot, then the view closed in the wait: after reopen the block has the one stroke, same points", () => {
		const want = blockDotKeptByTheWait();
		const { m, router } = open();
		dot(router, inBlock(30, 20));
		m.destroy();
		vi.advanceTimersByTime(200);
		expect(pointsOf(blockOnReopen()), "the close lost the dot").toEqual(want);
		expect(saved.filter((s) => s.pageId === BLOCK_1), "the block was saved more than once").toHaveLength(1);
	});

	it("a block dot, then a note switch in the wait: after reopen the block has the one stroke, same points", () => {
		const want = blockDotKeptByTheWait();
		const { m, router } = open();
		dot(router, inBlock(30, 20));
		switchTo(m, OTHER);
		vi.advanceTimersByTime(200);
		expect(pointsOf(blockOnReopen()), "the switch lost the dot").toEqual(want);
		expect(saved.filter((s) => s.pageId === BLOCK_1), "the block was saved more than once").toHaveLength(1);
		expect(inlineInk.strokes(OTHER), "the dot went to the note opened").toEqual([]);
	});

	function noteDotKeptByTheWait(): number[][][] {
		const { router } = open();
		dot(router, ON_NOTE);
		vi.advanceTimersByTime(200);
		const kept = pointsOf(inlineInk.strokes(PATH));
		inlineInk.applyRemove(PATH, inlineInk.strokes(PATH).map((s) => s.id));
		return kept;
	}

	function tapOutside(m: MountedOverlay) {
		const tap = Object.assign(penEvent("pointerdown", 1050, { pointerType: "mouse", x: 900, y: 40 }), {
			target: { nodeType: 1, id: "file list" },
			preventDefault: vi.fn(),
			stopPropagation: vi.fn(),
			stopImmediatePropagation: vi.fn(),
		});
		clock = 1050;
		for (const l of winListeners.filter((w) => w.win === m.doc.defaultView && w.type === "pointerdown")) l.fn(tap);
		return [tap.preventDefault, tap.stopPropagation, tap.stopImmediatePropagation].map((f) => f.mock.calls.length);
	}

	it("a note dot, then a tap outside the editor in the wait, then the switch it makes: the old note has the one stroke, same points; the new note none", () => {
		const want = noteDotKeptByTheWait();
		expect(want, "premise: the wait running out kept the note dot").toHaveLength(1);
		const { m, router } = open();
		dot(router, ON_NOTE);
		const eaten = tapOutside(m);
		switchTo(m, OTHER);
		vi.advanceTimersByTime(200);
		expect(pointsOf(inlineInk.strokes(PATH)), "the switch lost the note dot").toEqual(want);
		expect(inlineInk.strokes(OTHER), "the dot went to the note opened").toEqual([]);
		expect(eaten, "the tap was eaten").toEqual([0, 0, 0]);
	});

	it("guard: a note dot, then a switch with no input in the wait: nothing reaches the note opened", () => {
		const { m, router } = open();
		dot(router, ON_NOTE);
		switchTo(m, OTHER);
		vi.advanceTimersByTime(200);
		expect(inlineInk.strokes(OTHER), "the dot went to the note opened").toEqual([]);
	});

	it("guard: a note dot, then the view closed in the wait: the note keeps the one stroke", () => {
		const { router: first } = open();
		dot(first, ON_NOTE);
		vi.advanceTimersByTime(200);
		const want = pointsOf(inlineInk.strokes(PATH));
		expect(want, "premise: the wait running out kept the note dot").toHaveLength(1);
		inlineInk.applyRemove(PATH, inlineInk.strokes(PATH).map((s) => s.id));
		const { m, router } = open();
		dot(router, ON_NOTE);
		m.destroy();
		vi.advanceTimersByTime(200);
		expect(pointsOf(inlineInk.strokes(PATH)), "the close lost or doubled the note dot").toEqual(want);
	});

	it("a pressed pen row held when the note switches: the same pen's late down in the note opened takes nothing of it", () => {
		const { m, router } = open();
		const fed: number[] = [];
		const penRaw = m.o.penRaw as (samples: PenSample[], ev: PointerEvent) => void;
		m.o.penRaw = (samples: PenSample[], ev: PointerEvent) => {
			fed.push(...samples.map((s) => s.timestamp));
			penRaw.call(m.o, samples, ev);
		};
		clock = 1100;
		router.pointerMove(penEvent("pointermove", 1003, { ...ON_NOTE, coalesced: [1003] }));
		switchTo(m, OTHER);
		clock = 1300;
		router.pointerDown(penEvent("pointerdown", 1000, ON_NOTE));
		expect(fed, "a sample held before the switch joined the stroke in the note opened").toEqual([]);
	});

	function hostUnload(): { unload: (file: unknown) => void; calls: string[] } {
		const calls: string[] = [];
		return { calls, unload: (file) => void calls.push(`${(file as { path: string }).path} ${inlineInk.strokes(PATH).length}`) };
	}

	type ViewInfo = { file: unknown; onUnloadFile: (this: unknown, file: unknown) => unknown };
	const infoOf = (m: MountedOverlay) => (m.o.view as { state: { field(f: unknown): unknown } }).state.field(null) as ViewInfo;

	function switchByKeyboard(m: MountedOverlay, path: string): void {
		const info = infoOf(m);
		info.onUnloadFile(info.file);
		info.file = { path };
		const view = m.o.view as { state: Record<string, unknown> };
		view.state = { ...view.state };
		(m.o as { update(u: unknown): void }).update(U);
	}

	it("a note dot, then a note switch from the keyboard in the wait: the note left has the one stroke, same points, before its own unload runs; the note opened none", () => {
		const want = noteDotKeptByTheWait();
		expect(want, "premise: the wait running out kept the note dot").toHaveLength(1);
		const host = hostUnload();
		const { m, router } = open(host.unload);
		dot(router, ON_NOTE);
		switchByKeyboard(m, OTHER);
		vi.advanceTimersByTime(200);
		expect(pointsOf(inlineInk.strokes(PATH)), "the switch lost the note dot").toEqual(want);
		expect(inlineInk.strokes(OTHER), "the dot went to the note opened").toEqual([]);
		expect(host.calls, "the view's own unload ran once, on the note left, with the dot in it").toEqual([`${PATH} 1`]);
	});

	it("a block dot, then a note switch from the keyboard in the wait: after reopen the block has the one stroke, saved once; the note opened none", () => {
		const want = blockDotKeptByTheWait();
		const host = hostUnload();
		const { m, router } = open(host.unload);
		dot(router, inBlock(30, 20));
		switchByKeyboard(m, OTHER);
		vi.advanceTimersByTime(200);
		expect(pointsOf(blockOnReopen()), "the switch lost the dot").toEqual(want);
		expect(saved.filter((s) => s.pageId === BLOCK_1), "the block was saved more than once").toHaveLength(1);
		expect(inlineInk.strokes(OTHER), "the dot went to the note opened").toEqual([]);
		expect(host.calls, "the view's own unload ran once, on the note left").toEqual([`${PATH} 0`]);
	});

	const noteSteps = (m: MountedOverlay, path: string) => m.dispatched.flatMap((spec) => (spec as { effects?: unknown }).effects ?? [])
		.filter((e) => (e as { is?: (t: unknown) => boolean }).is?.(inkEffect) && (e as { value: { path?: string } }).value.path === path);

	it("the pen still down on the note at a switch from the keyboard: the note left has the stroke so far, once, with one step, before its own unload runs; the note opened none", () => {
		const host = hostUnload();
		const { m, router } = open(host.unload);
		penStillDown(router, ON_NOTE);
		switchByKeyboard(m, OTHER);
		vi.advanceTimersByTime(200);
		expect(pointsOf(inlineInk.strokes(PATH)), "the note left has not the one stroke").toHaveLength(1);
		expect(inlineInk.strokes(OTHER), "the stroke went to the note opened").toEqual([]);
		expect(noteSteps(m, PATH), "the stroke has not exactly one step").toHaveLength(1);
		expect(host.calls, "the view's own unload ran once, on the note left, with the stroke in it").toEqual([`${PATH} 1`]);
	});

	it("the pen still down in a block at a switch from the keyboard: the block has the stroke, saved once; neither note has it", () => {
		const host = hostUnload();
		const { m, router } = open(host.unload);
		penStillDown(router, inBlock(30, 20));
		switchByKeyboard(m, OTHER);
		vi.advanceTimersByTime(200);
		expect(saved.map((s) => s.pageId), "the block was not saved exactly once").toEqual([BLOCK_1]);
		expect(blockOnReopen(), "the block has not the one stroke").toHaveLength(1);
		expect([inlineInk.strokes(PATH), inlineInk.strokes(OTHER)], "the stroke went to a note").toEqual([[], []]);
	});

	it("a pen that lands while the view's own unload waits: the note left has the stroke so far as that unload ends, before the next note is named", async () => {
		let done = (): void => {};
		const { m, router } = open(() => new Promise<string>((r) => { done = () => r("its own answer"); }));
		const info = infoOf(m), left = info.onUnloadFile(info.file) as Promise<unknown>;
		penStillDown(router, ON_NOTE);
		expect(inlineInk.strokes(PATH), "premise: the pen is down, nothing is saved").toEqual([]);
		done();
		expect(await left, "what the view's own unload gave").toBe("its own answer");
		expect(inlineInk.strokes(PATH), "the note left has not the one stroke").toHaveLength(1);
	});

	it("the view's own unload fails: the view hears it as ever", async () => {
		const { m } = open(() => Promise.reject(new Error("no room on the disk")));
		const info = infoOf(m);
		await expect(info.onUnloadFile(info.file)).rejects.toThrow("no room on the disk");
	});

	function sizeHeldOffPage(): { m: MountedOverlay; router: InlinePenRouter } {
		const opened = open(() => {});
		penStillDown(opened.router, ON_NOTE);
		vi.spyOn(inlineInk, "fontRefPx").mockReturnValue(20);
		Object.assign(opened.m.o, { refFontPx: 16, fontZoom: 1, heldFontRef: PATH });
		opened.m.root.isConnected = false;
		return opened;
	}

	it("a tab closes under the pen with the note's letter size held: the stroke is kept at the zoom of that size, by which its line is found", () => {
		const { m } = sizeHeldOffPage(), info = infoOf(m);
		info.onUnloadFile(info.file);
		expect(inlineInk.strokes(PATH), "the note has not the one stroke").toHaveLength(1);
		expect([m.o.fontZoom, m.o.heldFontRef]).toEqual([0.8, null]);
	});

	it("a pane off the page for a moment (carried to a split or a window) loses the pen there: it has taken the note's letter size over", () => {
		const { m, router } = sizeHeldOffPage();
		router.finishActiveStroke();
		expect(inlineInk.strokes(PATH), "the note has not the one stroke").toHaveLength(1);
		expect([m.o.refFontPx, m.o.heldFontRef]).toEqual([20, null]);
	});

	it("guard: a note switch from the keyboard with no stroke waiting: the view's own unload runs once, nothing is drawn", () => {
		const host = hostUnload();
		const { m } = open(host.unload);
		switchByKeyboard(m, OTHER);
		expect(host.calls).toEqual([`${PATH} 0`]);
		expect(inlineInk.strokes(PATH)).toEqual([]);
		expect(inlineInk.strokes(OTHER)).toEqual([]);
	});

	it("guard: the overlay mounted again on its view under a later wrap (a board's): one wrap of ours, one settle per unload, the view's own unload once", () => {
		const host = hostUnload();
		const { m } = open(host.unload);
		const info = infoOf(m);
		const ours = info.onUnloadFile;
		const later = function (this: unknown, file: unknown) {
			return ours.call(this, file);
		};
		info.onUnloadFile = later;
		const o = m.o as unknown as { unmount(): void; mount(): void; router: InlinePenRouter | null };
		o.unmount();
		o.mount();
		expect(info.onUnloadFile, "a second wrap of ours went on the view, over the later one").toBe(later);
		const router = o.router;
		if (!router) throw new Error("the second mount built no router");
		const settle = vi.spyOn(router, "settleHeldLift");
		dot(router, ON_NOTE);
		switchByKeyboard(m, OTHER);
		expect(settle.mock.calls.filter(([by]) => by === "note switch"), "a second wrap of ours settled again").toHaveLength(1);
		expect(host.calls, "the view's own unload ran once").toEqual([`${PATH} 1`]);
	});

	it("guard: the view closed takes the wrap off its file unload; the prototype's is what the view has again", () => {
		const { m } = open(hostUnload().unload);
		const info = infoOf(m);
		expect(Object.prototype.hasOwnProperty.call(info, "onUnloadFile"), "premise: the mount wrapped the view's unload").toBe(true);
		m.destroy();
		expect(Object.prototype.hasOwnProperty.call(info, "onUnloadFile"), "the wrap outlived the view").toBe(false);
	});

	function eraserInBlock(on?: { x: number; y: number }): MountedOverlay {
		for (const p of [inBlock(30, 20), ON_NOTE]) {
			dot(open().router, p);
			vi.advanceTimersByTime(200);
		}
		const { m, router } = open(() => {});
		expect([blockOnReopen().length, inlineInk.strokes(PATH).length], "premise: a dot in each").toEqual([1, 1]);
		clock = 2000;
		router.pointerDown(penEvent("pointerdown", 2000, { ...inBlock(30, 20), buttons: 32 }));
		clock = 2010;
		if (on) router.pointerRawUpdate(penEvent("pointerrawupdate", 2008, { ...on, buttons: 32, coalesced: [2004, 2008] }));
		saved.length = 0;
		return m;
	}

	it("the eraser down in a block and gone on over the note's ink, another note opens: the block and the note keep all their ink", () => {
		const m = eraserInBlock(ON_NOTE);
		expect(inlineInk.strokes(PATH), "premise: the eraser has taken the note's dot").toEqual([]);
		switchByKeyboard(m, OTHER);
		vi.advanceTimersByTime(200);
		expect({ block: liveBlockPage(BLOCK_1)?.strokes.length, note: inlineInk.strokes(PATH).length, blockSaves: saved.length }).toEqual({ block: 1, note: 1, blockSaves: 0 });
	});

	it("the eraser down in a block alone, another note opens: what it took is saved, once, and the note keeps its ink", () => {
		const m = eraserInBlock();
		switchByKeyboard(m, OTHER);
		vi.advanceTimersByTime(200);
		expect({ block: blockOnReopen().length, note: inlineInk.strokes(PATH).length, blockSaves: saved.length }).toEqual({ block: 0, note: 1, blockSaves: 1 });
	});

	it("the pen still down at a note switch saves the block stroke once to its own block, with one step and nothing on the note", () => {
		const { m, router } = open();
		penStillDown(router, inBlock(30, 20));
		switchTo(m, OTHER);
		vi.advanceTimersByTime(200);
		expect(saved.filter((s) => s.pageId === BLOCK_1), "the block was not saved exactly once").toHaveLength(1);
		expect(saved.every((s) => s.pageId === BLOCK_1), "a save went to another page").toBe(true);
		expect(blockOnReopen(), "the block has not the one stroke").toHaveLength(1);
		expect(blockSteps(m), "the switch did not record exactly one step for the block").toHaveLength(1);
		expect(inlineInk.strokes(PATH), "the stroke went to the note left").toEqual([]);
		expect(inlineInk.strokes(OTHER), "the stroke went to the note opened").toEqual([]);
	});
});
