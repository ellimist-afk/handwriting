import { describe, expect, it } from "vitest";
import {
	PageBox,
	boxContains,
	fromPagePoint,
	livePages,
	noteSnipViewport,
	pageAt,
	pageRoom,
	pageSizePt,
	snipViewport,
	stepInRoom,
	strokePage,
	toPagePoint,
} from "./PageMap";

const SCALE = 1.8692810457516338;
const STRIDE = 1494;

function fixture(count = 100): PageBox[] {
	return Array.from({ length: count }, (_, i) => ({
		pageNumber: i + 1,
		leftPx: 14,
		topPx: i * STRIDE,
		widthPx: 1143,
		heightPx: 1480,
	}));
}

describe("pageSizePt", () => {
	it("recovers the page size in points from the measured box", () => {
		const size = pageSizePt(fixture()[0]!, SCALE)!;
		const bound = 1 / SCALE;
		expect(Math.abs(size.w - 612)).toBeLessThan(bound);
		expect(Math.abs(size.h - 792)).toBeLessThan(bound);
	});

	it("refuses a scale that cannot divide", () => {
		expect(pageSizePt(fixture()[0]!, 0)).toBeNull();
		expect(pageSizePt(fixture()[0]!, Number.NaN)).toBeNull();
	});
});

describe("round trip", () => {
	it("returns a point to where it started", () => {
		const box = fixture()[49]!;
		for (const [cx, cy] of [
			[14, box.topPx],
			[600, box.topPx + 700],
			[1156, box.topPx + 1479],
		]) {
			const p = toPagePoint(box, SCALE, cx!, cy!)!;
			const back = fromPagePoint(box, SCALE, p.x, p.y);
			expect(back.x).toBeCloseTo(cx!, 6);
			expect(back.y).toBeCloseTo(cy!, 6);
		}
	});

	it("puts the page's top-left corner at the origin", () => {
		const box = fixture()[49]!;
		const p = toPagePoint(box, SCALE, box.leftPx, box.topPx)!;
		expect(p.x).toBeCloseTo(0, 9);
		expect(p.y).toBeCloseTo(0, 9);
		expect(p.pageNumber).toBe(50);
	});

	it("is independent of zoom", () => {
		const lo: PageBox = { pageNumber: 3, leftPx: 14, topPx: 2988, widthPx: 1143, heightPx: 1480 };
		const k = 3.4916;
		const hi: PageBox = {
			pageNumber: 3,
			leftPx: 40,
			topPx: 9000,
			widthPx: lo.widthPx * k,
			heightPx: lo.heightPx * k,
		};
		const a = toPagePoint(lo, SCALE, lo.leftPx + lo.widthPx / 2, lo.topPx + lo.heightPx / 4)!;
		const b = toPagePoint(hi, SCALE * k, hi.leftPx + hi.widthPx / 2, hi.topPx + hi.heightPx / 4)!;
		expect(b.x).toBeCloseTo(a.x, 9);
		expect(b.y).toBeCloseTo(a.y, 9);
	});

	it("keeps honest coordinates for a point off the page", () => {
		const box = fixture()[0]!;
		const p = toPagePoint(box, SCALE, box.leftPx - 100, box.topPx - 50)!;
		expect(p.x).toBeLessThan(0);
		expect(p.y).toBeLessThan(0);
	});
});

describe("pageAt", () => {
	const boxes = fixture();

	it("finds the page a point is on", () => {
		expect(pageAt(boxes, 500, 0)!.pageNumber).toBe(1);
		expect(pageAt(boxes, 500, 73206 + 10)!.pageNumber).toBe(50);
		expect(pageAt(boxes, 500, 147906 + 1479)!.pageNumber).toBe(100);
	});

	it("takes the nearest page from the gap between two", () => {
		const gap = 1480 + 5;
		expect(pageAt(boxes, 500, gap)!.pageNumber).toBe(1);
		const nearNext = STRIDE - 3;
		expect(pageAt(boxes, 500, nearNext)!.pageNumber).toBe(2);
	});

	it("takes the nearest page from beyond the document", () => {
		expect(pageAt(boxes, 500, -500)!.pageNumber).toBe(1);
		expect(pageAt(boxes, 500, 999999)!.pageNumber).toBe(100);
	});

	it("has nothing to say about an empty document", () => {
		expect(pageAt([], 0, 0)).toBeNull();
	});

	it("boxContains is exclusive of nothing at the edges", () => {
		const b = boxes[0]!;
		expect(boxContains(b, b.leftPx, b.topPx)).toBe(true);
		expect(boxContains(b, b.leftPx + b.widthPx, b.topPx + b.heightPx)).toBe(true);
		expect(boxContains(b, b.leftPx - 1, b.topPx)).toBe(false);
	});
});

describe("strokePage", () => {
	it("binds a stroke to where it started, not where it ends", () => {
		const boxes = fixture();
		const start = strokePage(boxes, 500, 1400)!;
		expect(start.pageNumber).toBe(1);
	});
});

describe("pageRoom", () => {
	const page = { w: 300, h: 400 };
	const box = (x: number, y: number, width = 20, height = 10) => ({ x, y, width, height });

	it("is the way from the ink to each edge of its page", () => {
		expect(pageRoom([box(100, 50)], page)).toEqual({ minX: -100, maxX: 180, minY: -50, maxY: 340 });
	});

	it("is the least any one stroke has, so the ink moves together", () => {
		expect(pageRoom([box(100, 50), box(10, 380), box(270, 200)], page)).toEqual({ minX: -10, maxX: 10, minY: -50, maxY: 10 });
	});

	it("lets ink past an edge come back in and never go further out", () => {
		const room = pageRoom([box(290, -4)], page);
		expect(room.maxX, "further out to the right").toBe(0);
		expect(room.minX).toBe(-290);
		expect(room.minY === 0, "further out at the top").toBe(true);
		expect(room.maxY).toBe(394);
	});

	it("lets ink bigger than its page move only between its two edges, and always holds 0", () => {
		expect(pageRoom([box(-5, 100, 310)], page)).toMatchObject({ minX: -5, maxX: 5 });
		expect(pageRoom([box(20, 100, 310)], page)).toMatchObject({ minX: -30, maxX: 0 });
	});

	it("has no end for no ink", () => {
		expect(pageRoom([], page)).toEqual({ minX: -Infinity, maxX: Infinity, minY: -Infinity, maxY: Infinity });
	});
});

describe("stepInRoom", () => {
	it("gives a step inside the room back as it is", () => {
		expect(stepInRoom(3.3, 0.1, -10, 10)).toBe(0.1);
		expect(stepInRoom(3.3, -0.7, -10, 10)).toBe(-0.7);
		expect(stepInRoom(0, 1e9, -Infinity, Infinity)).toBe(1e9);
	});

	it("stops at the end of the room, takes no step past it, and comes back at once", () => {
		expect(stepInRoom(8, 5, -10, 10)).toBe(2);
		expect(stepInRoom(10, 5, -10, 10)).toBe(0);
		expect(stepInRoom(10, -5, -10, 10)).toBe(-5);
		expect(stepInRoom(-8, -5, -10, 10)).toBe(-2);
	});
});

describe("livePages", () => {
	it("mirrors the viewer's own window instead of guessing one", () => {
		const live = new Set([1, 50, 51, 52, 53, 54]);
		const got = livePages(fixture(), (n) => live.has(n)).map((b) => b.pageNumber);
		expect(got).toEqual([1, 50, 51, 52, 53, 54]);
	});

	it("carries nothing when the viewer has rendered nothing", () => {
		expect(livePages(fixture(), () => false)).toEqual([]);
	});
});

describe("snipViewport", () => {
	const W = 612;
	const H = 792;

	const CAP = 4_000_000;

	it("pads the selection on every side", () => {
		const vp = snipViewport({ x: 100, y: 200, width: 50, height: 30 }, 8, W, H, 2, CAP);
		expect(vp).toEqual({ x0: 92, y0: 192, x1: 158, y1: 238, scale: 2 });
	});

	it("clamps the pad at the page edges instead of leaving the page", () => {
		const vp = snipViewport({ x: 2, y: 2, width: 608, height: 788 }, 8, W, H, 2, CAP);
		expect(vp).toEqual({ x0: 0, y0: 0, x1: W, y1: H, scale: 2 });
	});

	it("caps the scale so the output AREA fits, and keeps the crop", () => {
		const vp = snipViewport({ x: 0, y: 0, width: 600, height: 100 }, 0, W, H, 10, 1_500_000);
		expect(vp).not.toBeNull();
		expect(vp!.scale).toBeCloseTo(5, 10);
		expect((vp!.x1 - vp!.x0) * vp!.scale * ((vp!.y1 - vp!.y0) * vp!.scale)).toBeCloseTo(1_500_000, 4);
	});

	it("a page-shaped crop is held to the same budget as a strip", () => {
		const vp = snipViewport({ x: 0, y: 0, width: W, height: H }, 0, W, H, 6, CAP)!;
		const area = (vp.x1 - vp.x0) * vp.scale * ((vp.y1 - vp.y0) * vp.scale);
		expect(area).toBeLessThanOrEqual(CAP + 1);
		expect(area).toBeGreaterThan(CAP * 0.99);
	});

	it("a selection entirely off the page is null, not an empty image", () => {
		expect(snipViewport({ x: 700, y: 100, width: 40, height: 40 }, 8, W, H, 2, CAP)).toBeNull();
	});

	it("degenerate inputs are null", () => {
		const b = { x: 10, y: 10, width: 20, height: 20 };
		expect(snipViewport(b, 8, 0, H, 2, CAP)).toBeNull();
		expect(snipViewport(b, 8, W, H, 0, CAP)).toBeNull();
		expect(snipViewport(b, 8, W, H, 2, 0)).toBeNull();
	});

	it("on a page, a box left of and above the page's corner is clamped to the corner", () => {
		const vp = snipViewport({ x: -9.38, y: -4, width: 100, height: 50 }, 8, W, H, 1, CAP);
		expect(vp).not.toBeNull();
		expect(vp!.x0).toBe(0);
		expect(vp!.y0).toBe(0);
		expect(vp!.x1).toBeCloseTo(98.62, 9);
		expect(vp!.y1).toBeCloseTo(54, 9);
	});
});

describe("noteSnipViewport", () => {
	const CAP = 4_000_000;
	const asBefore = (b: { x: number; y: number; width: number; height: number }, pxPerPt: number) =>
		snipViewport(b, 8, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, pxPerPt, CAP);

	it("keeps ink left of and above the origin, and the pad round it", () => {
		const vp = noteSnipViewport({ x: -9.38, y: -4, width: 100, height: 50 }, 8, 1, CAP);
		expect(vp, "a box below the origin is still a crop").not.toBeNull();
		expect.soft(vp!.x0, "left edge: the box's own x less the pad").toBeCloseTo(-17.38, 9);
		expect.soft(vp!.y0, "top edge: the box's own y less the pad").toBeCloseTo(-12, 9);
		expect(vp!.x1).toBeCloseTo(98.62, 9);
		expect(vp!.y1).toBeCloseTo(54, 9);
		expect(vp!.scale).toBe(1);
	});

	it("frames a box 8 or more from the origin exactly as before", () => {
		expect(noteSnipViewport({ x: 8, y: 8, width: 100, height: 50 }, 8, 1, CAP)).toEqual({ x0: 0, y0: 0, x1: 116, y1: 66, scale: 1 });
		const boxes: Array<[{ x: number; y: number; width: number; height: number }, number]> = [
			[{ x: 8, y: 8, width: 100, height: 50 }, 1],
			[{ x: 120.5, y: 3000.25, width: 640, height: 220 }, 2],
			[{ x: 33.3, y: 8.01, width: 17.7, height: 401.9 }, 1.25],
			[{ x: 10, y: 20, width: 3000, height: 2000 }, 2],
		];
		for (const [b, s] of boxes) expect(noteSnipViewport(b, 8, s, CAP), JSON.stringify(b) + " at " + s).toEqual(asBefore(b, s));
	});

	it("holds the grown crop to the same area cap", () => {
		const vp = noteSnipViewport({ x: -1500, y: -700, width: 2000, height: 1600 }, 8, 2, CAP)!;
		expect(vp.x0).toBe(-1508);
		expect(vp.y0).toBe(-708);
		expect(vp.scale).toBeLessThan(2);
		const width = Math.max(1, Math.round((vp.x1 - vp.x0) * vp.scale));
		const height = Math.max(1, Math.round((vp.y1 - vp.y0) * vp.scale));
		expect(width * height).toBeLessThanOrEqual(CAP);
	});

	it("degenerate inputs are null", () => {
		const b = { x: -10, y: -10, width: 20, height: 20 };
		expect(noteSnipViewport(b, 8, 0, CAP)).toBeNull();
		expect(noteSnipViewport(b, 8, 2, 0)).toBeNull();
		expect(noteSnipViewport({ ...b, width: Number.NaN }, 8, 2, CAP)).toBeNull();
	});
});
