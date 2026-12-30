import { afterEach, describe, expect, it, vi } from "vitest";
import { Direction } from "@codemirror/view";
import { inlineInk, InkOverlayPlugin } from "./InkOverlay";
import { bandMargin, type Band } from "./ScrollBand";

const CLIENT_W = 1184, CLIENT_H = 824, WIDE = 6000;
const margin = bandMargin(CLIENT_H, 1);

afterEach(() => { vi.restoreAllMocks(); inlineInk.byPath.delete("note.md"); });

function rig(room: boolean, past: number, canvas = true, picture = 0) {
	let writes = 0, reads = 0;
	const column = 40;
	if (picture) {
		inlineInk.byPath.set("note.md", {} as never);
		vi.spyOn(inlineInk, "images").mockReturnValue([{ id: "p", x: -(picture + column), y: 0 }] as never);
		vi.spyOn(inlineInk, "attachments").mockReturnValue([]);
	}
	const scroller = { scrollLeft: 0, scrollTop: 0, clientWidth: CLIENT_W, clientHeight: CLIENT_H, scrollWidth: room ? WIDE : CLIENT_W, scrollHeight: WIDE, getBoundingClientRect: () => { reads++; return { left: 300 }; } };
	const overlay = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	Object.assign(overlay, {
		container: { setCssStyles: () => void writes++ },
		view: { scrollDOM: scroller, contentHeight: WIDE, textDirection: Direction.LTR },
		cssScale: 1, fontZoom: 1, viewportPan: { x: 0, y: 0 }, bounceState: null, bandEase: null, band: null, bandSyncDeferred: false, bandFreeScrollWidth: null, canvasMode: canvas,
		frame: { locked: false }, router: { refreshRect: () => undefined },
		filePath: () => "note.md", inkReach: () => ({ left: past + column, frontier: { x: 0, y: 0 } }),
		columnLeft: () => { reads++; return 300 + (column - scroller.scrollLeft) * (overlay.cssScale as number); },
	});
	const sync = (): string => (overlay as unknown as { syncBand(): string }).syncBand();
	const band = (): Band => ({ ...(overlay.band as Band) });
	expect(sync(), "PREMISE: the first sync places the band").toBe("resized");
	return {
		scroller, overlay, sync, band, writes: () => writes, reads: () => reads,
		comesIn: (px: number): void => void (past = px),
		release: (px: number): void => void (overlay.bounceState = { hold: {}, fromX: px, fromY: 0, startedAt: 0, raf: 0 }),
		end: (): void => void (overlay.bounceState = null),
	};
}

describe("the slide back from past the left edge: the band's own margin first, a new size only for ink past that", () => {
	for (const past of [1, 32, margin]) it(`the note scrolls sideways and ink reaches ${past} px past the edge, the margin is ${margin}: the band is left alone from the release to behind the end`, () => {
		const r = rig(true, past), placed = r.band(), writes = r.writes();
		expect(placed.left, "PREMISE: the margin at the left").toBe(-margin);
		r.release(margin + 50);
		expect([r.sync(), r.sync()], "two syncs of the slide").toEqual(["none", "none"]);
		r.end();
		expect(r.sync(), "the sync behind it").toBe("none");
		expect([r.band(), r.writes() - writes]).toEqual([placed, 0]);
	});

	it("the same at 10 percent, the page let go 96 px of the screen past its edge", () => {
		const r = rig(true, 32);
		Object.assign(r.overlay, { cssScale: 0.1, pinchScaleNow: 0.1 });
		Object.assign(r.scroller, { clientWidth: CLIENT_W * 10, clientHeight: CLIENT_H * 10, scrollWidth: WIDE * 10, scrollHeight: WIDE * 10 });
		expect(r.sync(), "PREMISE: the zoom's own size").toBe("resized");
		const placed = r.band();
		r.release(96);
		expect(r.sync(), "the slide").toBe("none");
		r.end();
		expect(r.sync(), "behind it").toBe("none");
		expect(r.band()).toEqual(placed);
	});

	for (const [what, past, picture] of [["ink", 900, 0], ["a picture, with ink nearer,", 32, 900], ["ink, with a picture nearer,", 900, 32]] as const) it(`${what} further past the edge than the margin: the band is widened once, over all the slide shows of it, and goes back behind the end`, () => {
		const r = rig(true, past, true, picture), placed = r.band();
		r.release(margin + 50);
		expect(r.sync(), "the release").toBe("resized");
		expect(r.band().left, "the band holds what the slide shows").toBeLessThanOrEqual(-(margin + 50));
		expect(r.sync(), "a later sync of the slide").toBe("none");
		r.end();
		expect(r.sync(), "behind it").toBe("resized");
		expect(r.band()).toEqual(placed);
	});

	it("Infinite canvas off, as before: in a note that scrolls sideways the band is widened by the ink's reach, margin or not, and goes back behind the end", () => {
		const r = rig(true, 32, false), placed = r.band();
		expect(placed.left, "PREMISE: the margin at the left").toBe(-margin);
		r.release(96);
		expect(r.sync(), "the release").toBe("resized");
		expect([r.band().left, r.band().width]).toEqual([-(margin + 32), placed.width + 32]);
		expect(r.sync(), "a later sync of the slide").toBe("none");
		r.end();
		expect(r.sync(), "behind it").toBe("resized");
		expect(r.band()).toEqual(placed);
	});

	for (const canvas of [true, false]) it(`the note does not scroll sideways, so the band has no margin there: it is widened by the ink's reach, Infinite canvas ${canvas ? "on" : "off"}`, () => {
		const r = rig(false, 32, canvas), placed = r.band();
		expect([placed.left, placed.width], "PREMISE: no margin").toEqual([0, CLIENT_W]);
		r.release(96);
		expect(r.sync()).toBe("resized");
		expect([r.band().left, r.band().width]).toEqual([-32, CLIENT_W + 32]);
	});

	it("the note was scrolled back to its left end and the band stands short there: ink past its left side is taken in", () => {
		const r = rig(true, margin - 20);
		r.scroller.scrollLeft = 1000; r.sync();
		r.scroller.scrollLeft = 60; expect(r.sync(), "PREMISE: the band follows the scroll").toBe("moved");
		r.scroller.scrollLeft = 0; expect(r.sync(), "PREMISE: the last part of the way moves no band").toBe("none");
		expect(r.band().left, "PREMISE: it ends short of the ink").toBeGreaterThan(-(margin - 20));
		r.release(margin + 50);
		r.sync();
		expect(r.band().left).toBeLessThanOrEqual(-(margin - 20));
	});

	it("a margin that waits for its scroll since a lasso lift holds nothing: the ink past the edge is taken in", () => {
		const r = rig(false, 32);
		r.overlay.bandGrowthMayWait = true;
		r.scroller.scrollWidth = WIDE;
		expect(r.sync(), "PREMISE: the margin waits").toBe("none");
		r.release(96);
		r.sync();
		expect(r.band().left).toBeLessThanOrEqual(-32);
	});

	it("the release brings another size with it, a zoom's: one new size, and none behind the slide", () => {
		const r = rig(false, 32);
		r.scroller.scrollWidth = WIDE;
		r.release(96);
		expect(r.sync(), "the release").toBe("resized");
		const taken = r.band();
		expect(taken.left).toBeLessThanOrEqual(-32);
		r.end();
		expect(r.sync(), "behind it").toBe("none");
		expect(r.band()).toEqual(taken);
	});

	const QUARTER = 0.25, LOW = 260 / QUARTER, low = bandMargin(LOW, QUARTER), screen = (px: number): number => px / QUARTER;
	const atQuarter = (past: number, height: number): ReturnType<typeof rig> => {
		const r = rig(true, screen(past));
		Object.assign(r.overlay, { cssScale: QUARTER, pinchScaleNow: QUARTER });
		Object.assign(r.scroller, { clientWidth: screen(CLIENT_W), clientHeight: height, scrollWidth: screen(WIDE), scrollHeight: screen(WIDE) });
		expect(r.sync(), "PREMISE: the zoom's own size").toBe("resized");
		return r;
	};

	it("ink comes in while the page slides, in a low pane at 25 percent: the band is widened for it once, and goes back behind the end", () => {
		const r = atQuarter(40, LOW), placed = r.band();
		expect([placed.left, low * QUARTER], "PREMISE: its margin").toEqual([-low, 65]);
		r.release(96);
		expect(r.sync(), "the release, the ink there is lies in the margin").toBe("none");
		r.comesIn(screen(94));
		expect(r.sync(), "the sync behind the new ink").toBe("resized");
		expect(r.band().left, "the band holds the new ink").toBeLessThanOrEqual(-screen(94));
		const taken = r.band();
		r.comesIn(screen(900));
		expect([r.sync(), r.sync()], "more ink in the same slide").toEqual(["none", "none"]);
		expect(r.band()).toEqual(taken);
		r.end(); r.comesIn(screen(40));
		expect(r.sync(), "behind it").toBe("resized");
		expect(r.band()).toEqual(placed);
	});

	it("the pane is made lower while the page slides: its smaller margin and the widening come in one new size", () => {
		const r = atQuarter(90, screen(CLIENT_H));
		r.release(96);
		expect(r.sync(), "the release").toBe("none");
		r.scroller.clientHeight = LOW;
		expect(r.sync(), "the pane's new size").toBe("resized");
		expect(r.band().left, "the band holds the ink the slide shows").toBeLessThanOrEqual(-screen(90));
		expect(r.sync(), "a later sync of the slide").toBe("none");
	});

	it("the pane is made as wide as the note while the page slides, so the margin goes: the ink past the edge is taken in", () => {
		const r = rig(true, 32);
		r.release(96);
		expect(r.sync(), "the release").toBe("none");
		r.scroller.clientWidth = WIDE;
		expect(r.sync(), "the pane's new size").toBe("resized");
		expect(r.band().left, "the band holds the ink the slide shows").toBeLessThanOrEqual(-32);
		expect(r.sync(), "a later sync of the slide").toBe("none");
	});

	it("a quiet slide: no new size in twelve syncs, and the layout is read once", () => {
		const r = rig(true, 32), reads = r.reads();
		r.release(96);
		for (let i = 0; i < 12; i++) expect(r.sync(), `sync ${i} of the slide`).toBe("none");
		expect(r.reads() - reads, "the text's place and the pane's, once each").toBe(2);
	});

	it("Infinite canvas off, as before: the answer of the let-go stands, ink that comes in while the page slides changes no size", () => {
		const r = rig(true, 0, false);
		r.release(96);
		expect(r.sync(), "the release, no ink there").toBe("none");
		r.comesIn(900);
		expect(r.sync(), "the sync behind the new ink").toBe("none");
	});

	it("at 7 percent, where each new size moves the scale read back by a few millionths: ink that comes in makes one new size at most", () => {
		const r = rig(true, 40), scale = 0.07;
		Object.assign(r.overlay, { cssScale: scale, pinchScaleNow: scale });
		Object.assign(r.scroller, { clientWidth: Math.round(CLIENT_W / scale), clientHeight: Math.round(260 / scale), scrollWidth: 200000, scrollHeight: 200000 });
		expect(r.sync(), "PREMISE: the zoom's own size").toBe("resized");
		r.release(96);
		let sizes = 0;
		for (let i = 0; i < 40; i++) {
			if (i === 3) r.comesIn(1340);
			if (r.sync() !== "resized") continue;
			sizes++;
			r.overlay.cssScale = scale * (1 + sizes * 3e-6);
		}
		expect(sizes).toBeLessThanOrEqual(1);
	});
});
