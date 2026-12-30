import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { strokeFrom } from "../ink/ScribbleErase.fixture";
import type { InkStroke } from "../ink/Stroke";
import { blockPageWithStrokes, fittedBlockBox } from "./BlockGrow";
import * as Session from "./BlockInkSession";
import { blockFrame, blockPictureFrame } from "./BlockSvgWriter";
import { inkToSvgSliced } from "../ink/SvgExport";

const ROW = 24;
const WIDTH = 640;
const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;
const BLOCK_2 = `${NOTE_ID}.block2`;

const inkTo = (label: string, y: number): InkStroke => strokeFrom(label, [{ x: 20, y: Math.max(0, y - 10) }, { x: 60, y }]);
const inkRight = (label: string, x: number): InkStroke => strokeFrom(label, [{ x: 40, y: 20 }, { x, y: 30 }]);
const bottomOf = (s: InkStroke): number => s.bbox.y + s.bbox.height;
const rightOf = (s: InkStroke): number => s.bbox.x + s.bbox.width;

function block(pageId: string, height: number, strokes: InkStroke[] = [], locked = false): PageData {
	const page = { ...emptyPage(pageId), surface: "block" } as PageData;
	page.blockBox = locked ? { width: WIDTH, height, locked: true } : { width: WIDTH, height };
	page.strokes = strokes;
	return page;
}

const setLock = (pageId: string, on: boolean, base?: PageData, rows?: number, cap?: number): boolean =>
	(Session as unknown as { setBlockLock: (id: string, on: boolean, b?: PageData, r?: number, c?: number) => boolean }).setBlockLock(pageId, on, base, rows, cap);

let scheduled: Array<{ pageId: string; data: PageData }>;
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	scheduled = [];
	Session.setBlockSaves({ schedule: (pageId, data) => void scheduled.push({ pageId, data }) });
	Session.bindBlockPermission(() => true);
});
afterEach(() => {
	Session.setBlockSaves(null);
	vi.unstubAllGlobals();
});

describe("a locked block keeps its size", () => {
	it("L1: ink written under the last row is saved whole, and the box keeps its width and height", () => {
		const page = block(BLOCK_1, 3 * ROW, [inkTo("a", 20)], true);
		const low = inkTo("low", 6 * ROW);
		const next = blockPageWithStrokes(page, [...page.strokes, low], ROW);
		expect(next.blockBox).toEqual({ width: WIDTH, height: 3 * ROW, locked: true });
		expect(next.strokes.map((s) => s.id)).toEqual(["a", "low"]);
		expect(next.strokes[1]).toBe(low);
		expect(bottomOf(low)).toBeGreaterThan(3 * ROW);
	});

	it("L2: a stroke past the right and bottom edges is saved whole, and the box does not widen", () => {
		const page = block(BLOCK_1, 3 * ROW, [], true);
		const path = [
			{ x: 40, y: 20 },
			{ x: WIDTH + 60, y: 30 },
			{ x: WIDTH + 200, y: 3 * ROW + 40 },
			{ x: 300, y: 3 * ROW + 90 },
			{ x: 80, y: 50 },
		];
		const wide = strokeFrom("wide", path);
		const next = blockPageWithStrokes(page, [wide], ROW, WIDTH + 1000);
		expect(next.blockBox).toEqual({ width: WIDTH, height: 3 * ROW, locked: true });
		expect(next.strokes[0]).toBe(wide);
		const inFile = (JSON.parse(serializePage(next)) as { strokes: Array<Record<string, unknown>> }).strokes;
		expect(inFile).toHaveLength(1);
		expect(inFile[0]!.pts ?? inFile[0]!.ptsd, "the file's stroke has no packed points").toBeDefined();
		const back = parsePage(serializePage(next), "fallback").data.strokes[0]!.points;
		expect(back, "the points read back").toHaveLength(path.length);
		path.forEach((p, i) => {
			expect(back[i]!.x, `point ${i}: x`).toBeCloseTo(p.x, 1);
			expect(back[i]!.y, `point ${i}: y`).toBeCloseTo(p.y, 1);
			expect(back[i]!.pressure, `point ${i}: pressure`).toBeCloseTo(0.5, 2);
			expect(back[i]!.t, `point ${i}: time`).toBe(i * 4);
		});
	});

	it("L3: erasing the lowest ink does not shrink the box", () => {
		const high = inkTo("high", 20);
		const page = block(BLOCK_1, 9 * ROW, [high, inkTo("low", 7 * ROW)], true);
		const next = blockPageWithStrokes(page, [high], ROW);
		expect(next.blockBox).toEqual({ width: WIDTH, height: 9 * ROW, locked: true });
	});

	it("L4: an undo and a redo of a stroke change the ink and leave the box", () => {
		const page = block(BLOCK_1, 3 * ROW, [inkTo("a", 20)], true);
		const low = inkTo("low", 6 * ROW);
		const added = Session.changeBlockStrokes(BLOCK_1, (list) => [...list, low], page, ROW);
		const undone = Session.changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "low"), page, ROW);
		const redone = Session.changeBlockStrokes(BLOCK_1, (list) => [...list, low], page, ROW);
		for (const p of [added, undone, redone]) expect(p?.blockBox).toMatchObject({ width: WIDTH, height: 3 * ROW, locked: true });
		expect(undone?.strokes.map((s) => s.id)).toEqual(["a"]);
		expect(redone?.strokes.map((s) => s.id)).toEqual(["a", "low"]);
	});

	it("L5: the lock is saved with the box and read back on reopen, with every stroke", () => {
		const page = block(BLOCK_1, 3 * ROW, [inkTo("a", 20), inkTo("low", 6 * ROW)], true);
		const saved = serializePage(page);
		expect(JSON.parse(saved).blockBox).toEqual({ width: WIDTH, height: 3 * ROW, locked: true });
		const back = parsePage(saved, "fallback").data;
		expect(back.blockBox).toEqual({ width: WIDTH, height: 3 * ROW, locked: true });
		expect(back.strokes.map((s) => s.id)).toEqual(["a", "low"]);
		expect(serializePage(back)).toBe(saved);
	});

	it("L6: the picture of a locked block holds the ink past its bottom and right edges", () => {
		const points = Array.from({ length: 9 }, (_, i) => {
			const a = (i * Math.PI) / 16;
			return { x: 400 + 440 * Math.sin(a), y: 20 + 140 * Math.sin(2 * a), pressure: 0.5, t: i * 4 };
		});
		const curve: InkStroke = { id: "curve", tool: "pen", color: "#222222", width: 2, points, bbox: { x: 398, y: 18, width: 444, height: 144 }, createdAt: 1 };
		const page = block(BLOCK_1, 3 * ROW, [inkTo("a", 20), curve], true);
		expect(blockPictureFrame(page), "the picture's frame: the box widened to x 842 and deepened to y 162").toEqual({ x: 0, y: 0, width: 842, height: 162 });
	});
});

describe("unlocking and the lock's timing", () => {
	it("L7: unlocking fits the box once to all the ink, saved once; the next stroke fits as before", () => {
		const a = inkTo("a", 20);
		const low = inkTo("low", 6 * ROW);
		const page = block(BLOCK_1, 3 * ROW, [a, low], true);
		const draws: PageData[] = [];
		const stop = Session.drawBlockChanges(BLOCK_1, (p) => void draws.push(p));
		expect(setLock(BLOCK_1, false, page, ROW, WIDTH)).toBe(true);
		const want = fittedBlockBox({ width: WIDTH, height: 3 * ROW }, [a, low], ROW, WIDTH)!;
		expect(scheduled).toHaveLength(1);
		expect(scheduled[0]!.data.blockBox).toEqual(want);
		expect(scheduled[0]!.data.strokes).toBe(page.strokes);
		expect(draws).toHaveLength(1);
		const lower = inkTo("lower", 9 * ROW);
		const next = Session.changeBlockStrokes(BLOCK_1, (list) => [...list, lower], page, ROW, WIDTH);
		expect(next?.blockBox?.height).toBe(fittedBlockBox(want, [a, low, lower], ROW, WIDTH)!.height);
		expect(next?.blockBox?.locked).toBeUndefined();
		stop();
	});

	it("L8: pressed while a pen contact is down, the lock waits for the lift, then changes once", () => {
		const page = block(BLOCK_1, 3 * ROW, [inkTo("a", 20)]);
		Session.beginBlockContact(BLOCK_1);
		try {
			expect(setLock(BLOCK_1, true, page, ROW)).toBe(true);
			expect(scheduled).toHaveLength(0);
		} finally {
			Session.endBlockContact(BLOCK_1);
		}
		expect(scheduled).toHaveLength(1);
		expect(scheduled[0]!.data.blockBox).toEqual({ width: WIDTH, height: 3 * ROW, locked: true });
		expect(Session.liveBlockPage(BLOCK_1)?.blockBox?.locked).toBe(true);
	});

	it("L9: locking one block leaves another block resizing", () => {
		const one = block(BLOCK_1, 3 * ROW, [inkTo("a", 20)]);
		const two = block(BLOCK_2, 3 * ROW, [inkTo("b", 20)]);
		expect(setLock(BLOCK_1, true, one, ROW)).toBe(true);
		const low = inkTo("low", 6 * ROW);
		const lockedNext = Session.changeBlockStrokes(BLOCK_1, (list) => [...list, low], one, ROW);
		const openNext = Session.changeBlockStrokes(BLOCK_2, (list) => [...list, low], two, ROW);
		expect(lockedNext?.blockBox?.height).toBe(3 * ROW);
		expect(openNext?.blockBox?.height).toBeGreaterThan(3 * ROW);
		expect(openNext?.blockBox?.locked).toBeUndefined();
	});

	it("L10: a page never locked saves byte-same with no lock field, and fits its ink as before", () => {
		const head = '{"schemaVersion":1,"pageId":"11111111-2222-3333-4444-555555555555.block1","surface":"block","blockBox":{"width":640,"height":';
		const strokeA = '{"id":"a","tool":"pen","color":"#222222","width":2.2,"createdAt":1,"pts":[20,10,0.5,0,60,20,0.5,4]}';
		const strokeLow = '{"id":"low","tool":"pen","color":"#222222","width":2.2,"createdAt":1,"pts":[20,134,0.5,0,60,144,0.5,4]}';
		const BASE_PAGE = `${head}72},"textBoxes":[],"images":[],"strokes":[${strokeA}]}`;
		const BASE_NEXT = `${head}240},"textBoxes":[],"images":[],"strokes":[${strokeA},${strokeLow}]}`;
		const page = block(BLOCK_1, 3 * ROW, [inkTo("a", 20)]);
		expect(serializePage(page), "a page never locked saves other bytes than the base").toBe(BASE_PAGE);
		const low = inkTo("low", 6 * ROW);
		const next = blockPageWithStrokes(page, [...page.strokes, low], ROW);
		expect(next.blockBox, "the fit after a low stroke: ten rows of 24 at the base").toEqual({ width: WIDTH, height: 240 });
		expect(serializePage(next), "the fitted page saves other bytes than the base").toBe(BASE_NEXT);
	});

	it("L11: a sync read of the older file landing after the lock was set keeps the lock and both devices' ink", () => {
		const a = inkTo("a", 20);
		const page = block(BLOCK_1, 3 * ROW, [a]);
		const first = Session.changeBlockStrokes(BLOCK_1, (list) => list, page, ROW)!;
		const read = Session.blockReadStart(BLOCK_1, first);
		expect(setLock(BLOCK_1, true, first, ROW)).toBe(true);
		const theirs = inkTo("theirs", 30);
		const older = block(BLOCK_1, 3 * ROW, [a, theirs]);
		Session.blockPageRead(BLOCK_1, older, read);
		const now = Session.liveBlockPage(BLOCK_1)!;
		expect(now.blockBox?.locked).toBe(true);
		expect(now.strokes.map((s) => s.id).sort()).toEqual(["a", "theirs"]);
		expect(scheduled.at(-1)?.data.blockBox?.locked).toBe(true);
		expect(first.blockBox, "the premise: the first fit is four rows").toEqual({ width: WIDTH, height: 4 * ROW });
		expect(now.blockBox, "the live box after the read is not the box that was locked").toEqual({ width: WIDTH, height: 4 * ROW, locked: true });
		expect(scheduled.at(-1)?.data.blockBox, "the save after the read is not the box that was locked").toEqual({ width: WIDTH, height: 4 * ROW, locked: true });
	});

	it("L12: the picture of an unlocked block held at a pane cap holds the ink past the cap", () => {
		const wide = inkRight("wide", WIDTH + 400);
		const page = blockPageWithStrokes(block(BLOCK_1, 3 * ROW), [wide], ROW, WIDTH + 100);
		expect(page.blockBox!.width).toBeLessThan(rightOf(wide));
		expect(blockPictureFrame(page)!.width).toBeGreaterThanOrEqual(rightOf(wide));
	});
});

describe("the saved lock field and the picture", () => {
	it("L13: the field reads as locked only when it is true: absent, true, and odd values round trip", () => {
		const raw = (locked: unknown): string => {
			const o = JSON.parse(serializePage(block(BLOCK_1, 3 * ROW, [inkTo("a", 20)]))) as { blockBox: Record<string, unknown> };
			if (locked !== undefined) o.blockBox.locked = locked;
			return JSON.stringify(o);
		};
		const absent = parsePage(raw(undefined), "fallback").data;
		expect(absent.blockBox, "absent reads unlocked").toEqual({ width: WIDTH, height: 3 * ROW });
		expect("locked" in JSON.parse(serializePage(absent)).blockBox, "absent is written back absent").toBe(false);
		const on = parsePage(raw(true), "fallback").data;
		expect(on.blockBox?.locked, "true reads locked").toBe(true);
		expect(JSON.parse(serializePage(on)).blockBox.locked, "true is written back true").toBe(true);
		for (const odd of [1, "true", false, null, {}]) {
			const back = parsePage(raw(odd), "fallback").data;
			expect(back.blockBox, `${JSON.stringify(odd)} reads as a box`).toEqual({ width: WIDTH, height: 3 * ROW });
			expect(back.blockBox?.locked, `${JSON.stringify(odd)} reads locked`).toBeUndefined();
			expect("locked" in JSON.parse(serializePage(back)).blockBox, `${JSON.stringify(odd)} is written as a lock`).toBe(false);
		}
	});

	it("L14: the picture of an unlocked block whose ink fits its box is byte-same with the box's own frame", async () => {
		const page = blockPageWithStrokes(block(BLOCK_1, 3 * ROW), [inkTo("a", 20), inkRight("r", WIDTH - 40)], ROW, WIDTH);
		const frame = blockPictureFrame(page)!;
		expect(frame, "the picture frame is the box").toEqual(blockFrame(page));
		const svgOf = (f: NonNullable<ReturnType<typeof blockFrame>>): Promise<string | null> => inkToSvgSliced(page.strokes, { pageId: BLOCK_1 }, async () => true, 4, () => 0, f);
		expect(await svgOf(frame)).toBe(await svgOf(blockFrame(page)!));
	});

	it("L15: the lock is not in the picture: a locked block's picture is the same page's picture unlocked", async () => {
		const strokes = [inkTo("a", 20), inkTo("low", 6 * ROW), inkRight("wide", WIDTH + 200)];
		const locked = block(BLOCK_1, 3 * ROW, strokes, true);
		const open = block(BLOCK_1, 3 * ROW, strokes);
		const svgOf = async (p: PageData): Promise<string | null> => inkToSvgSliced(p.strokes, { pageId: BLOCK_1 }, async () => true, 4, () => 0, blockPictureFrame(p)!);
		const svg = await svgOf(locked);
		expect(svg).toBe(await svgOf(open));
		expect(svg, "the picture names the lock").not.toMatch(/\block/i);
	});

	it("L16: ink above the top edge and left of the left edge leaves the picture's frame at 0, 0 with the box's size", () => {
		const upLeft = strokeFrom("up-left", [{ x: -60, y: -40 }, { x: 80, y: 30 }]);
		expect(upLeft.bbox.x, "the stroke starts left of the left edge").toBeLessThanOrEqual(-60);
		expect(upLeft.bbox.y, "the stroke starts above the top edge").toBeLessThanOrEqual(-40);
		for (const locked of [false, true]) {
			const page = block(BLOCK_1, 3 * ROW, [inkTo("a", 20), upLeft], locked);
			expect(blockPictureFrame(page), `locked ${locked}: the picture's frame`).toEqual({ x: 0, y: 0, width: WIDTH, height: 3 * ROW });
		}
	});
});
