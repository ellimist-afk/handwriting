import { describe, expect, it } from "vitest";
import { barClearance, canvasClearance, columnClearance, stripClearance, topBars, type Box } from "./StripClearance";

const box = (left: number, top: number, right: number, bottom: number): Box => ({
	left,
	top,
	right,
	bottom,
});

const PANE = box(0, 0, 420, 700);
const WIDE = box(0, 0, 1200, 700);
const ACTIONS = box(346, 7, 412, 33);
const WIDE_ACTIONS = box(1126, 7, 1192, 33);

const GAP = 8;

describe("stripClearance: nothing in the way, nothing moved", () => {
	it("does nothing when the pane has no actions row at all", () => {
		expect(
			stripClearance({
				corner: "top-right",
				strip: box(8, 8, 412, 48),
				actions: null,
				pane: PANE,
				gap: GAP,
			})
		).toEqual({ x: 0, y: 0 });
	});

	it("does nothing for a collapsed, zero-sized actions row", () => {
		expect(
			stripClearance({
				corner: "top-left",
				strip: box(8, 8, 412, 48),
				actions: box(0, 0, 0, 0),
				pane: PANE,
				gap: GAP,
			})
		).toEqual({ x: 0, y: 0 });
	});

	it("does nothing for a strip that starts below the actions row", () => {
		expect(
			stripClearance({
				corner: "top-right",
				strip: box(8, 48, 412, 88),
				actions: ACTIONS,
				pane: PANE,
				gap: GAP,
			})
		).toEqual({ x: 0, y: 0 });
	});

	it("does nothing for a bottom corner, which overlaps only horizontally", () => {
		expect(
			stripClearance({
				corner: "bottom-right",
				strip: box(8, 652, 412, 692),
				actions: ACTIONS,
				pane: PANE,
				gap: GAP,
			})
		).toEqual({ x: 0, y: 0 });
	});
});

describe("stripClearance: sideways, where there is room beside the actions", () => {
	it("slides a narrow pill left, clear of the actions by the gap", () => {
		const got = stripClearance({
			corner: "top-right",
			strip: box(375, 11, 409, 45),
			actions: ACTIONS,
			pane: PANE,
			gap: GAP,
		});
		expect(got.y).toBe(0);
		expect(409 + got.x).toBe(ACTIONS.left - GAP);
	});

	it("slides a full strip left on a pane wide enough for it", () => {
		const got = stripClearance({
			corner: "top-right",
			strip: box(788, 8, 1192, 48),
			actions: WIDE_ACTIONS,
			pane: WIDE,
			gap: GAP,
		});
		expect(got.y).toBe(0);
		expect(1192 + got.x).toBe(WIDE_ACTIONS.left - GAP);
		expect(788 + got.x).toBeGreaterThanOrEqual(WIDE.left);
	});

	it("slides a left-corner strip RIGHT, past the actions", () => {
		const got = stripClearance({
			corner: "top-left",
			strip: box(8, 8, 120, 48),
			actions: box(60, 7, 126, 33),
			pane: WIDE,
			gap: GAP,
		});
		expect(got.y).toBe(0);
		expect(8 + got.x).toBe(126 + GAP);
	});
});

describe("stripClearance: down, where sideways would leave the pane", () => {
	it("drops a full-width strip below the actions instead of off the pane", () => {
		const strip = box(8, 8, 412, 48);
		const got = stripClearance({
			corner: "top-right",
			strip,
			actions: ACTIONS,
			pane: PANE,
			gap: GAP,
		});
		expect(got.x).toBe(0);
		expect(strip.top + got.y).toBe(ACTIONS.bottom + GAP);
	});

	it("takes the same way out from a top-left corner on a narrow pane", () => {
		const strip = box(8, 8, 412, 48);
		const got = stripClearance({
			corner: "top-left",
			strip,
			actions: ACTIONS,
			pane: PANE,
			gap: GAP,
		});
		expect(got.x).toBe(0);
		expect(strip.top + got.y).toBe(ACTIONS.bottom + GAP);
	});

	it("clears the actions row and no more", () => {
		const strip = box(8, 8, 412, 48);
		const shortActions = box(346, 7, 412, 20);
		const got = stripClearance({
			corner: "top-right",
			strip,
			actions: shortActions,
			pane: PANE,
			gap: GAP,
		});
		expect(strip.top + got.y).toBe(shortActions.bottom + GAP);
	});
});

describe("stripClearance: a middle dodges away from the actions, whichever side they are", () => {
	const pane = box(0, 0, 1000, 800);
	const gap = 8;

	const centredStrip = box(400, 10, 600, 50);

	it("goes LEFT when the actions sit to its right", () => {
		const actions = box(560, 10, 640, 50);
		const out = stripClearance({ corner: "top-center", strip: centredStrip, actions, pane, gap });
		expect(out.x).toBeLessThan(0);
		expect(centredStrip.right + out.x).toBeLessThanOrEqual(actions.left - gap + 0.001);
	});

	it("goes RIGHT when the actions sit to its left", () => {
		const actions = box(360, 10, 440, 50);
		const out = stripClearance({ corner: "top-center", strip: centredStrip, actions, pane, gap });
		expect(out.x).toBeGreaterThan(0);
		expect(centredStrip.left + out.x).toBeGreaterThanOrEqual(actions.right + gap - 0.001);
	});

	it("still moves nothing when there is no overlap", () => {
		const actions = box(900, 10, 980, 50);
		const out = stripClearance({ corner: "top-center", strip: centredStrip, actions, pane, gap });
		expect(out).toEqual({ x: 0, y: 0 });
	});

	it("leaves the corner rule exactly as it was", () => {
		const actions = box(560, 10, 640, 50);
		const right = stripClearance({ corner: "top-right", strip: centredStrip, actions, pane, gap });
		const left = stripClearance({ corner: "top-left", strip: centredStrip, actions, pane, gap });
		expect(right.x).toBeLessThan(0);
		expect(left.x).toBeGreaterThan(0);
	});
});

describe("B edge selection and partial PDF bands", () => {
	const pill = box(375, 11, 409, 45);
	const dodge = (band: Box) => stripClearance({
		corner: "top-right", strip: pill, actions: ACTIONS, pane: PANE, gap: GAP, bands: [band],
	});

	it("drops when only the sideways destination hits a partial band", () => {
		expect(dodge(box(310, 12, 330, 31))).toEqual({ x: 0, y: 30 });
	});

	it("keeps the sideways move when only the original box met the band", () => {
		expect(dodge(box(380, 12, 400, 31))).toEqual({ x: -71, y: 0 });
	});
});

describe("a board's toolbar against Canvas's bars (barClearance)", () => {
	const board = box(0, 0, 1440, 760);
	const cardBar = box(623.5, 696, 816.5, 744);
	const controls = box(1398, 8, 1432, 300);
	const bars = [cardBar, controls];
	const at = (corner: Parameters<typeof barClearance>[0]["corner"], strip: Box, pane = board, list: (Box | null)[] = bars) =>
		barClearance({ corner, strip, bars: list, pane, gap: GAP });

	it("bottom-center over the card bar goes up, gap clear of its top", () => {
		expect(at("bottom-center", box(590, 710, 850, 752))).toEqual({ x: 0, y: 696 - GAP - 752 });
	});

	it("a spot clear of every bar does not move", () => {
		expect(at("bottom-right", box(1172, 710, 1432, 752))).toEqual({ x: 0, y: 0 });
		expect(at("middle-center", box(590, 359, 850, 401))).toEqual({ x: 0, y: 0 });
	});

	it("the default corner and the edge columns are left to their own rules", () => {
		expect(at("top-right", box(1172, 8, 1432, 50))).toEqual({ x: 0, y: 0 });
		expect(at("right-edge", box(1384, 200, 1432, 560))).toEqual({ x: 0, y: 0 });
		expect(at("left-edge", box(600, 690, 648, 752))).toEqual({ x: 0, y: 0 });
	});

	it("a strip that cannot go up inside the pane goes down below the bar", () => {
		const narrow = box(0, 0, 300, 760);
		expect(at("top-center", box(20, 8, 280, 50), narrow, [box(258, 8, 292, 300)])).toEqual({ x: 0, y: 300 + GAP - 8 });
	});

	it("the shorter of up and down wins when both stay inside the pane", () => {
		expect(at("middle-center", box(100, 380, 360, 422), board, [box(0, 400, 1440, 600)])).toEqual({ x: 0, y: 400 - GAP - 422 });
		expect(at("middle-center", box(100, 580, 360, 622), board, [box(0, 400, 1440, 600)])).toEqual({ x: 0, y: 600 + GAP - 580 });
	});

	it("stays where it is when neither move fits inside the pane", () => {
		const short = box(0, 0, 400, 80);
		expect(at("middle-center", box(70, 19, 330, 61), short, [box(0, 10, 400, 70)])).toEqual({ x: 0, y: 0 });
	});

	it("a bar with no area, or none, is not in the way", () => {
		expect(at("bottom-center", box(590, 710, 850, 752), board, [box(623.5, 744, 623.5, 744), null])).toEqual({ x: 0, y: 0 });
	});

	it("after one move it checks the next bar from where the strip now is", () => {
		const above = box(560, 600, 880, 680);
		expect(at("bottom-center", box(590, 710, 850, 752), board, [cardBar, above])).toEqual({ x: 0, y: 600 - GAP - 752 });
	});

	it("canvasClearance: the default corner answers as columnClearance did for the controls alone, in either bar order", () => {
		const strip = box(1164, 8, 1424, 50);
		const before = columnClearance({ corner: "top-right", strip, column: controls, pane: board, gap: GAP });
		expect(before.x).toBeLessThan(0);
		for (const list of [[controls, cardBar], [cardBar, controls]]) {
			expect(canvasClearance({ corner: "top-right", strip, bars: list, pane: board, gap: GAP })).toEqual(before);
		}
	});

	it("canvasClearance: any other spot is barClearance", () => {
		const strip = box(590, 710, 850, 752);
		expect(canvasClearance({ corner: "bottom-center", strip, bars, pane: board, gap: GAP })).toEqual(at("bottom-center", strip));
		expect(canvasClearance({ corner: "right-edge", strip: box(1384, 200, 1432, 560), bars, pane: board, gap: GAP })).toEqual({ x: 0, y: 0 });
	});

	it("topBars: an edge column keeps below the controls column, never below the card bar at the pane's foot", () => {
		expect(topBars(bars, board)).toEqual([controls]);
		expect(topBars([cardBar, controls, box(0, 0, 0, 0)], box(0, 0, 390, 420))).toEqual([controls]);
	});
});
