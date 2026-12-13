/**
 * A HOST'S RIGHT AND BOTTOM WALLS (a PDF page's edges) BOUND THE DRAG AS TOP AND LEFT DO.
 *
 * A shape dragged past the right or bottom wall slides back whole by wallSlide's rule: the wall at its edge, or where the
 * fitted box already was past it. A shape larger than the page: top and left win, the rest is cut at the edge by the
 * preview canvas. A note passes no walls and lands where it did.
 *
 * Runs the real SnapPreview with a fit that returns a fixed figure, the screen and the world units the same.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SnapPreview } from "./SnapPreview";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { DWELL_MS } from "../ink/ShapeSnap";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A square outline from (lo, lo) to (hi, hi) at width 2, so its box is padded 4 units each side. */
function square(lo: number, hi: number): InkStroke {
	const points = [[lo, lo], [hi, lo], [hi, hi], [lo, hi], [lo, lo]].map(([x, y], i) => ({ x: x!, y: y!, pressure: 0.5, t: i * 40 }));
	return { id: "fig", tool: "pen", color: "#fff", width: 2, points, bbox: computeBBox(points, 4), createdAt: 1 };
}

/** Hold the pen until `figure` shows, then drag from `from` to `to`; the shape the gesture end takes. */
function dragTo(figure: InkStroke, from: { x: number; y: number }, to: { x: number; y: number }, walls?: { right: number; bottom: number }): InkStroke {
	const body = square(20, 40);
	const p = new SnapPreview({
		clock: { setTimeout: (fn: TimerHandler, ms?: number) => setTimeout(fn as () => void, ms) as unknown as number, clearTimeout: (id: number) => clearTimeout(id) },
		valid: () => true,
		snapshot: () => [body],
		show: () => true,
		hide: () => {},
		...(walls ? { walls } : {}),
	}, () => figure);
	p.start(30, 30);
	vi.advanceTimersByTime(DWELL_MS + 50);
	expect(p.holding, "precondition: the figure shows").toBe(true);
	p.move(from.x, from.y);
	p.move(to.x, to.y);
	const shown = p.take([body]);
	expect(shown, "precondition: the gesture end took the shape").not.toBeNull();
	return shown!;
}

const right = (s: InkStroke): number => s.bbox.x + s.bbox.width;
const bottom = (s: InkStroke): number => s.bbox.y + s.bbox.height;

describe("a held shape dragged toward a host's right and bottom walls", () => {
	// Centre (930, 930), half 26; the drag scales it by 4 (capped): points 930 +- 104, box 822..1038.
	const FIG = (): InkStroke => square(904, 956);
	const FROM = { x: 964, y: 930 };
	const TO = { x: 1150, y: 930 };

	it("note, no walls: a drag far right and down lands where it does today, about its centre", () => {
		const shown = dragTo(FIG(), FROM, TO);
		expect(shown.bbox.x, "moved off its centre").toBeCloseTo(822, 6);
		expect(shown.bbox.y, "moved off its centre").toBeCloseTo(822, 6);
		expect(right(shown), "a note has no right wall").toBeCloseTo(1038, 6);
		expect(bottom(shown), "a note has no bottom wall").toBeCloseTo(1038, 6);
	});

	it("slides back whole onto the right and bottom walls, its size kept", () => {
		const free = dragTo(FIG(), FROM, TO);
		const shown = dragTo(FIG(), FROM, TO, { right: 1000, bottom: 1000 });
		expect(Math.abs(right(shown) - 1000), "the box did not land on the right wall").toBeLessThanOrEqual(1e-6);
		expect(Math.abs(bottom(shown) - 1000), "the box did not land on the bottom wall").toBeLessThanOrEqual(1e-6);
		expect(shown.bbox.width, "squashed, not slid").toBeCloseTo(free.bbox.width, 6);
		expect(shown.bbox.height, "squashed, not slid").toBeCloseTo(free.bbox.height, 6);
		expect(Math.max(...shown.points.map(q => q.x)), "the points are not one pad inside the right wall").toBeCloseTo(996, 6);
	});

	it("a figure whose box already sat past the right wall stops where it was, not further", () => {
		const shown = dragTo(FIG(), FROM, TO, { right: 950, bottom: 2000 });
		expect(Math.abs(right(shown) - 960), "the box did not stop at the wall its grab was already past").toBeLessThanOrEqual(1e-6);
		expect(bottom(shown), "clear of the bottom wall, so not moved down there").toBeCloseTo(1038, 6);
	});

	it("larger than the page: top and left win, the rest runs past the right and bottom edges", () => {
		// Centre (50, 50), half 30; dragged to 4x: points 50 +- 120, box -74..174, wider than a 100-unit page.
		const shown = dragTo(square(20, 80), { x: 90, y: 50 }, { x: 250, y: 50 }, { right: 100, bottom: 100 });
		expect(Math.abs(shown.bbox.x), "the left wall did not win").toBeLessThanOrEqual(1e-6);
		expect(Math.abs(shown.bbox.y), "the top wall did not win").toBeLessThanOrEqual(1e-6);
		expect(right(shown), "precondition: larger than the page").toBeGreaterThan(100);
	});

	it("control: a figure clear of the walls is resized about its centre and not moved", () => {
		const shown = dragTo(FIG(), FROM, TO, { right: 5000, bottom: 5000 });
		expect(shown.bbox.x).toBeCloseTo(822, 6);
		expect(right(shown)).toBeCloseTo(1038, 6);
	});
});
