import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { penEvent } from "../../test/routerHarness";
import { blockLayout } from "../blocks/BlockEmbed";
import { listBlock } from "../blocks/BlockHits";
import { bindBlockPermission, liveBlockPage, setBlockSaves } from "../blocks/BlockInkSession";
import { emptyPage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { inlineInk } from "./InkOverlay";
import { finishLiveStrokesOnHide, type InlinePenRouter } from "./InlinePenRouter";
import { mountOverlay, RigWin, type MountedOverlay } from "./mountRig.test.util";
import { noteCameras, setNoteCameraStore } from "./NoteCamera";

const PATH = "pane-close-block.md";
const BLOCK_1 = "11111111-2222-3333-4444-555555555555.block1";
const LEFT = 100;
const TOP = 200;
const LAYOUT = blockLayout({ width: 300, height: 72 }, 600, 24, 2)!;
const inBlock = (x: number, y: number) => ({ x: LEFT + x * LAYOUT.cam.zoom, y: TOP + y * LAYOUT.cam.zoom });
const ON_NOTE = { x: 400, y: 450 };

let clock = 0;

function blockPage(): PageData {
	const page = emptyPage(BLOCK_1);
	page.surface = "block";
	page.blockBox = { width: 300, height: 72 };
	return page;
}

describe("a block stroke still in contact when its pane closes", () => {
	let mounted: MountedOverlay[];
	let unlist: Array<() => void>;
	let fake: FakeAdapter;
	let store: PageStore;

	beforeEach(() => {
		clock = 0;
		vi.spyOn(performance, "now").mockImplementation(() => clock);
		vi.spyOn(RigWin.prototype, "addEventListener").mockImplementation(() => undefined);
		vi.spyOn(RigWin.prototype, "removeEventListener").mockImplementation(() => undefined);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		mounted = [];
		unlist = [];
		setNoteCameraStore({ load: () => null, save: () => {} });
		inlineInk.applyRemove(PATH, inlineInk.strokes(PATH).map((s) => s.id));
		setBlockSaves(null);
		fake = new FakeAdapter();
		fake.dirs.add(".handwriting");
		(globalThis as { window?: unknown }).window ??= globalThis;
		store = new PageStore({ vault: { adapter: fake } } as never);
		setBlockSaves(store);
		bindBlockPermission(() => true);
	});

	afterEach(() => {
		for (const off of unlist) off();
		for (const m of mounted) if (m.o.container) m.destroy();
		setBlockSaves(null);
		noteCameras.clear();
		inlineInk.applyRemove(PATH, inlineInk.strokes(PATH).map((s) => s.id));
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	function open(): { m: MountedOverlay; router: InlinePenRouter } {
		const m = mountOverlay(PATH);
		mounted.push(m);
		const view = m.o.view as Record<string, unknown>;
		view.requestMeasure = () => {};
		const wrap = {
			isConnected: true,
			getBoundingClientRect: () => ({ left: LEFT, top: TOP, right: LEFT + LAYOUT.cssWidth, bottom: TOP + LAYOUT.cssHeight }),
		} as unknown as HTMLElement;
		const base = blockPage();
		unlist.push(listBlock(view as never, {
			wrap,
			pageId: BLOCK_1,
			layout: () => LAYOUT,
			pen: { page: () => liveBlockPage(BLOCK_1) ?? base, fontZoom: () => 2, dpr: () => 1, wet: () => null },
		}));
		const router = m.o.router as InlinePenRouter | null;
		if (!router) throw new Error("the mount built no router");
		return { m, router };
	}

	function strokeStillDown(router: InlinePenRouter, p: { x: number; y: number }): void {
		clock = 1000;
		router.pointerDown(penEvent("pointerdown", 1000, p));
		for (let i = 1; i <= 10; i++) {
			const t = 1000 + i * 8;
			clock = t + 2;
			const q = { x: p.x + i * 6, y: p.y + i * 3 };
			router.pointerRawUpdate(penEvent("pointerrawupdate", t, { ...q, coalescedSamples: [{ t, ...q, pressure: 0.5 }] }));
		}
	}

	function lift(router: InlinePenRouter, p: { x: number; y: number }): void {
		clock = 1100;
		router.pointerUpOrCancel(penEvent("pointerup", 1098, { x: p.x + 60, y: p.y + 30, pressure: 0, buttons: 0 }));
	}

	async function blockCold(): Promise<number> {
		await vi.advanceTimersByTimeAsync(5_000);
		await store.flush();
		const page = await new PageStore({ vault: { adapter: fake } } as never).load(BLOCK_1);
		return page?.data.strokes.length ?? 0;
	}

	it("the pane closed with the pen down mid-stroke in the block: the block keeps the stroke", async () => {
		const { m, router } = open();
		strokeStillDown(router, inBlock(30, 20));
		expect((m.o as { blockContact?: unknown }).blockContact, "premise: a block contact is live").toBeTruthy();
		expect((m.o as { builder?: unknown }).builder ?? null, "premise: no note stroke builder").toBeNull();
		m.destroy();
		expect(liveBlockPage(BLOCK_1)?.strokes.length ?? 0, "the live block page has the stroke").toBe(1);
		expect(await blockCold(), "the stroke is in the block page read cold").toBe(1);
	});

	it("the same stroke on the note outside the block, the pane closed mid-stroke: the note keeps it", async () => {
		const { m, router } = open();
		strokeStillDown(router, ON_NOTE);
		expect((m.o as { builder?: unknown }).builder, "premise: a note stroke builder is live").toBeTruthy();
		m.destroy();
		await vi.advanceTimersByTimeAsync(5_000);
		expect(inlineInk.strokes(PATH), "the note's ink store has the stroke").toHaveLength(1);
		expect(await blockCold(), "nothing reaches the block").toBe(0);
	});

	it("the same block stroke lifted, then the pane closed: the block keeps it once", async () => {
		const { m, router } = open();
		const p = inBlock(30, 20);
		strokeStillDown(router, p);
		lift(router, p);
		m.destroy();
		expect(await blockCold(), "the stroke is in the block page read cold").toBe(1);
	});

	it("the same block stroke ended by the hide and quit path, then the pane closed: the block keeps it once", async () => {
		const { m, router } = open();
		strokeStillDown(router, inBlock(30, 20));
		finishLiveStrokesOnHide();
		m.destroy();
		expect(await blockCold(), "the stroke is in the block page read cold").toBe(1);
	});
});
