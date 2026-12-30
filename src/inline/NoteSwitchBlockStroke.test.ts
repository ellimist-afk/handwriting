import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { penEvent } from "../../test/routerHarness";
import { blockLayout } from "../blocks/BlockEmbed";
import { listBlock } from "../blocks/BlockHits";
import { bindBlockPermission, liveBlockPage, setBlockSaves } from "../blocks/BlockInkSession";
import { BlockPenContact } from "../blocks/BlockPenContact";
import { emptyPage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { inlineInk } from "./InkOverlay";
import { finishLiveStrokesOnHide, type InlinePenRouter } from "./InlinePenRouter";
import { mountOverlay, RigWin, type MountedOverlay } from "./mountRig.test.util";
import { noteCameras, setNoteCameraStore } from "./NoteCamera";

const PATH = "note-switch-block.md";
const OTHER = "note-switch-other.md";
const BLOCK_1 = "11111111-2222-3333-4444-777777777777.block1";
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

describe("a block stroke still in contact when the note in its pane switches", () => {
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
		for (const p of [PATH, OTHER]) inlineInk.applyRemove(p, inlineInk.strokes(p).map((s) => s.id));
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
		for (const p of [PATH, OTHER]) inlineInk.applyRemove(p, inlineInk.strokes(p).map((s) => s.id));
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

	function switchTo(m: MountedOverlay, path: string): void {
		const view = m.o.view as { state: { field(): { file: { path: string } } } };
		view.state.field().file = { path };
		(m.o.update as (u: object) => void)({ transactions: [] });
		expect(m.o.lastPath, `premise: the pane shows ${path}`).toBe(path);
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

	it("(a) a block stroke on the glass is saved to its block when the note switches, and is there after coming back", async () => {
		const { m, router } = open();
		strokeStillDown(router, inBlock(30, 20));
		expect((m.o as { blockContact?: unknown }).blockContact, "premise: a block contact is live").toBeTruthy();
		expect((m.o as { builder?: unknown }).builder ?? null, "premise: no note stroke builder").toBeNull();
		switchTo(m, OTHER);
		expect(liveBlockPage(BLOCK_1)?.strokes.length ?? 0, "the live block page has the stroke after the switch").toBe(1);
		expect((m.o as { blockContact?: unknown }).blockContact ?? null, "the contact is over after the switch").toBeNull();
		switchTo(m, PATH);
		expect(await blockCold(), "the stroke is in the block page read cold").toBe(1);
	});

	it("(a0) the same block stroke lifted first, then the switch and back, is kept", async () => {
		const { m, router } = open();
		const p = inBlock(30, 20);
		strokeStillDown(router, p);
		lift(router, p);
		switchTo(m, OTHER);
		switchTo(m, PATH);
		expect(await blockCold()).toBe(1);
	});

	it("(a1) the switch finishes the block contact and does not cancel it", async () => {
		const cancel = vi.spyOn(BlockPenContact.prototype, "cancel");
		const { m, router } = open();
		strokeStillDown(router, inBlock(30, 20));
		expect((m.o as { blockContact?: unknown }).blockContact instanceof BlockPenContact, "premise: a pen contact in the block").toBe(true);
		const finish = vi.spyOn(router, "finishActiveStroke");
		const abandon = vi.spyOn(router, "abandonActiveStroke");
		switchTo(m, OTHER);
		expect(cancel, "the switch cancels the block contact").not.toHaveBeenCalled();
		expect(finish.mock.results.map((r) => r.value), "the switch finishes the live stroke once").toEqual([true]);
		expect(abandon.mock.results.every((r) => r.value === false), "nothing is left for the abandon to tear down").toBe(true);
	});

	it("(b) a plain note stroke on the glass is dropped by the switch as before, and nothing reaches the other note", async () => {
		const { m, router } = open();
		strokeStillDown(router, ON_NOTE);
		expect((m.o as { builder?: unknown }).builder, "premise: a note stroke builder is live").toBeTruthy();
		switchTo(m, OTHER);
		const onOther = inlineInk.strokes(OTHER).length;
		switchTo(m, PATH);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(onOther, "nothing leaks to the other note").toBe(0);
		expect(inlineInk.strokes(PATH).length, "the note stroke is dropped, as it was before").toBe(0);
	});

	it("(c) reading view toggle mid block stroke, modelled as the scroller losing pointer capture, keeps the stroke", async () => {
		const { m, router } = open();
		const p = inBlock(30, 20);
		strokeStillDown(router, p);
		expect((m.o as { blockContact?: unknown }).blockContact, "premise: a block contact is live").toBeTruthy();
		clock = 1100;
		(router as unknown as { endPenStroke(e: PointerEvent, b: boolean): void }).endPenStroke(
			penEvent("lostpointercapture", 1098, { x: p.x + 60, y: p.y + 30, pressure: 0, buttons: 0 }), false);
		expect(await blockCold()).toBe(1);
	});

	it("(d) pop-out close mid block stroke, the pop-out's hide then the pane destroy, keeps the stroke", async () => {
		const { m, router } = open();
		strokeStillDown(router, inBlock(30, 20));
		finishLiveStrokesOnHide((router as unknown as { winRef: Window }).winRef);
		m.destroy();
		expect(await blockCold()).toBe(1);
	});
});
