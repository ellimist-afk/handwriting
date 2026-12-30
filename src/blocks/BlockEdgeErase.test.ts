import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { strokesHitByCircle } from "../ink/Eraser";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { drawnBox } from "../ink/StrokeOutline";
import { invertInkOp, type InkOp } from "../inline/InkHistory";
import { setEraserRadiusPx, setEraserWholeStrokes } from "../inline/InkOverlayToolState";
import { emptyPage, type PageData } from "../model/PageData";
import { blockLayout, type BlockLayout } from "./BlockEmbed";
import type { BlockHit } from "./BlockHits";
import { applyBlockInkOp, bindBlockPermission, forgetBlockPage, liveBlockPage, setBlockSaves } from "./BlockInkSession";
import { BlockPenContact } from "./BlockPenContact";

type P = [number, number];
const BLOCK = "11111111-2222-3333-4444-555555555555.block1", ROW = 24, W = 700, H = 5 * ROW, RING = 10;
const SIDES = ["right", "bottom", "left", "top"] as const;
type Side = (typeof SIDES)[number];
const LOCKS = [["its size locked", true], ["its size not locked", false]] as const;
const EDGES = SIDES.flatMap((side) => LOCKS.map(([lock, locked]) => [side, lock, locked] as const));

const at = (side: Side, past: number, along: number): P =>
	side === "right" ? [W + past, along] : side === "left" ? [-past, along] : side === "bottom" ? [along, H + past] : [along, -past];
function seen(side: Side, s: InkStroke): number {
	const b = drawnBox(s);
	return side === "right" ? W - b.x : side === "left" ? b.x + b.width : side === "bottom" ? H - b.y : b.y + b.height;
}
function ink(tool: "pen" | "highlighter", width: number, points: P[], hard = false): InkStroke {
	const pts = points.map(([x, y], i) => ({ x, y, pressure: hard ? 1 : 0.5, t: i * 8 }));
	return { id: "edge", tool, color: "#222222", width, points: pts, bbox: computeBBox(pts, width * 2), createdAt: 1, ...(hard ? { pressureProfile: "exp7" as const } : {}) };
}
const line = (side: Side, past: number): P[] => Array.from({ length: 13 }, (_, i) => at(side, past, 30 + i * 5));
const middle = (): InkStroke => ({ ...ink("pen", 2.2, [[300, 60], [340, 64]]), id: "middle" });

function block(strokes: InkStroke[], locked: boolean): BlockHit {
	const first = { ...emptyPage(BLOCK), surface: "block", blockBox: { width: W, height: H, ...(locked ? { locked: true as const } : {}) }, strokes } as PageData;
	const now = (): PageData => liveBlockPage(BLOCK) ?? first;
	const layout = (): BlockLayout => blockLayout(now().blockBox!, W, ROW, 1, { room: 900, infinite: true })!;
	const rect = (): object => ({ left: 0, top: 0, right: layout().cssWidth, bottom: layout().cssHeight, width: layout().cssWidth, height: layout().cssHeight });
	expect([layout().cssWidth, layout().cssHeight, layout().cam.zoom], "premise: the frame").toEqual([W, H, 1]);
	return { pageId: BLOCK, wrap: { isConnected: true, getBoundingClientRect: rect, clientWidth: W } as unknown as HTMLElement, layout, pen: { page: now, fontZoom: () => 1, dpr: () => 1, wet: () => null } };
}
function rub(hit: BlockHit, [first, ...road]: P[]): InkOp | null {
	const sample = ([x, y]: P, i: number) => ({ x, y, pressure: 0.5, timestamp: i * 8, tiltX: 0, tiltY: 0 });
	const c = BlockPenContact.start(hit, sample(first!, 0), { clientX: first![0], clientY: first![1], pointerType: "pen" }, 1, true)!;
	c.move(road.map((p, i) => sample(p, i + 1)));
	return c.lift();
}
const strokesNow = (hit: BlockHit): InkStroke[] => hit.pen!.page().strokes;

describe.each([["whole strokes", true], ["pixels", false]] as const)("the eraser at the edge of a handwriting block, %s", (_, whole) => {
	beforeEach(() => {
		setBlockSaves({ schedule: () => {} });
		bindBlockPermission(() => true);
		setEraserRadiusPx(RING);
		setEraserWholeStrokes(whole);
	});
	afterEach(() => {
		forgetBlockPage(BLOCK);
		setBlockSaves(null);
		setEraserWholeStrokes(true);
	});

	function taken(hit: BlockHit, road: P[]): void {
		const before = strokesNow(hit), kept = structuredClone(before), [x, y] = road.at(-1)!;
		const op = rub(hit, road), now = strokesNow(hit);
		expect(now.map((s) => s.id), "the ink under the ring").not.toContain("edge");
		expect(now, "the ink elsewhere").toContain(before[1]);
		expect(strokesHitByCircle(now, x, y, RING - 0.1), "ink left under the ring").toEqual([]);
		expect(now.length > 1, "pieces past the ring").toBe(!whole);
		expect(applyBlockInkOp(invertInkOp(op!)), "premise: an Undo").toBe(true);
		expect(strokesNow(hit), "after Undo").toEqual(kept);
	}
	function stays(hit: BlockHit, road: P[]): void {
		const before = strokesNow(hit), kept = structuredClone(before);
		expect(rub(hit, road), "a step for Undo").toBeNull();
		expect(strokesNow(hit), "the ink").toEqual(kept);
	}

	it.each(EDGES)("a highlighter whose middle runs 3 past the %s edge, a band of it seen, is taken, %s", (side, _lock, locked) => {
		const s = ink("highlighter", 16, line(side, 3));
		expect(seen(side, s), "premise: the band that is seen").toBeGreaterThan(4);
		taken(block([s, middle()], locked), [at(side, -40, 60), at(side, -2.5, 60)]);
	});

	it.each(EDGES)("a pen pressed hard whose middle runs past the %s edge by more than half its set width, its rim seen, is taken, %s", (side, _lock, locked) => {
		const s = ink("pen", 2.2, line(side, 2), true);
		expect([2 > s.width / 2, seen(side, s) > 0.5], "premise: only its rim is seen").toEqual([true, true]);
		taken(block([s, middle()], locked), [at(side, -40, 60), at(side, -2.5, 60)]);
	});

	it.each(EDGES)("ink wholly past the %s edge stays, the ring on it and over the edge, %s", (side, _lock, locked) => {
		for (const s of [ink("highlighter", 16, line(side, 12)), ink("pen", 2.2, line(side, 5))]) {
			expect(seen(side, s), "premise: none of it is seen").toBeLessThan(0);
			stays(block([s, middle()], locked), [at(side, -40, 60), at(side, -2.5, 60), at(side, 5, 60), at(side, 14, 60)]);
			forgetBlockPage(BLOCK);
		}
	});

	it.each(SIDES)("a quick word out over the %s edge, no sample near it: a ring wholly past the edge takes nothing, one on the edge takes it", (side) => {
		const s = ink("pen", 2.2, [-40, -10, 20, 50].map((past) => at(side, past, 60)));
		const hit = block([s, middle()], true);
		stays(hit, [at(side, -40, 90), at(side, 14, 90), at(side, 14, 60), at(side, 40, 60)]);
		taken(hit, [at(side, -40, 90), at(side, 2, 60)]);
	});

	it.each([["right bottom", 1, 1], ["left bottom", -1, 1], ["right top", 1, -1], ["left top", -1, -1]] as const)("a quick word across the %s corner, seen there between two samples past the edges, is taken", (_corner, sx, sy) => {
		const inside = (dx: number, dy: number): P => [sx > 0 ? W - dx : dx, sy > 0 ? H - dy : dy];
		const s = ink("pen", 2.2, [inside(60, 60), inside(30, 45), inside(-3, 21), inside(21, -3), inside(45, -20)]);
		taken(block([s, middle()], true), [inside(80, 20), inside(9, 9)]);
	});
});
