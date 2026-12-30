import { describe, expect, it } from "vitest";
import type { InkOverlayPlugin } from "./InkOverlay";
import { canHaveShown, keepPictures, leastOf, noWorse, pictureUnderPen } from "./SeenPicture";

const picture = (laid: number, told = Infinity, row = 0) => ({ laid, told, mark: `${laid}`, doc: null, k: 1, left: 0, held: null, rows: [], others: 0, going: false, row });
type Picture = ReturnType<typeof picture>;
const at = (pictures: Picture[], pen: number, heard = pen) => canHaveShown(pictures, pen, heard).map(p => p.laid);
function back(pictures: Picture[], pen: number, now: number): number {
	const ways = canHaveShown(pictures, pen, pen).map(p => now - (p as Picture).row);
	return ways[leastOf(ways)] ?? 0;
}
const before = picture(-500, -490);

describe("the pictures the glass can have shown at a pen's own time", () => {
	it.each<[string, Picture[], number, number, number[]]>([
		["the last one, its frame over for more than two refreshes", [before, picture(0, 3)], 40, 40, [0]],
		["its frame over for less: that one or the one before", [before, picture(0, 3)], 15, 15, [0, -500]],
		["laid out 7 ms before, less than a refresh of a slow screen: a fast one can have it", [before, picture(0, 3)], 7, 300, [0, -500]],
		["heard before the page was laid out for it", [before, picture(8, 11)], 7, 300, [-500]],
		["the pen is older than its layout", [before, picture(0, 3)], -10, 300, [-500]],
		["nobody has told of its end till the pen was heard, 180 ms late", [before, picture(0)], 120, 300, [0, -500]],
		["three frames of a page that moves, and the one before them", [before, picture(0, 3), picture(16, 19), picture(32, 35)], 42, 42, [32, 16, 0]],
		["the last picture of a zoom that ran, with the landing's own not painted yet", [picture(-Infinity, -Infinity), picture(0)], -1, 40, [-Infinity]],
		["none is certain", [picture(0, 3)], 15, 15, []],
		["the pen is older than all that is kept", [picture(0, 3), picture(20, 23)], -10, 300, []],
	])("%s", (_, pictures, pen, heard, all) => { expect(at(pictures.map(p => ({ ...p })), pen, heard)).toEqual(all); });
	it("the pen's own event tells that a frame is over, for the pen that comes next", () => {
		const all = [before, picture(0)];
		expect([at(all, 20, 25), all[1]!.told, at(all, 60)]).toEqual([[0, -500], 25, [0]]);
	});
});

function app() {
	let now = 0, off = 0, taskAt = Infinity, nextFrame = (): void => {}, laidOut = (): void => {}, frameOver = (): void => {};
	const pane = { scrollTop: 1000, scrollLeft: 0, scrollHeight: 5000, clientHeight: 500, scrollWidth: 800, clientWidth: 800, getBoundingClientRect: () => ({ left: 0, right: 800, top: 0, bottom: 500, width: 800, height: 500 }) };
	const top = (n: number) => 20 * n + off - pane.scrollTop, box = (from: number, high: number) => ({ left: 0, right: 800, top: from, bottom: from + high, width: 800, height: high });
	const rows: Element[] = Array.from({ length: 200 }, (_, n) => ({ n, isConnected: true, classList: { contains: () => false }, getBoundingClientRect: () => box(top(n), 20), get nextElementSibling() { return rows[n + 1] ?? null; }, get previousElementSibling() { return rows[n - 1] ?? null; } }) as unknown as Element);
	const port1 = { onmessage: () => {}, close: () => {} };
	const winRef = {
		performance: { now: () => now }, addEventListener: () => {}, removeEventListener: () => {},
		requestAnimationFrame: (f: () => void) => { nextFrame = f; },
		ResizeObserver: class { constructor(f: () => void) { laidOut = f; } observe() {} disconnect() {} },
		MessageChannel: class { port1 = port1; port2 = { postMessage: () => { taskAt = now + 2; frameOver = () => { port1.onmessage(); }; } }; },
	};
	const router = { claimX: 300, claimY: null as number | null, claimAt: 0, activeIsFinger: false, cb: {} };
	const o = {
		winRef, router, container: pane, lastPath: "a.md", canvasMode: false, cssScale: 1, scale: 1, fontZoom: 1, pinchScaleNow: 1, pinchPreview: null, selection: { size: 0 }, viewportPan: { x: 0, y: 0 }, inkPaintAwaitsMeasure: true,
		syncCamera: () => {}, writeViewportPan: () => {}, setViewportScroll: (_: number, to: number) => { pane.scrollTop = to; },
		view: {
			scrollDOM: pane, scaleY: 1, state: { doc: { length: 2000 } }, get documentTop() { return top(0); }, requestMeasure: () => {}, elementAtHeight: () => null,
			contentDOM: { children: rows, firstElementChild: rows[0], getBoundingClientRect: () => box(top(0), 4000) },
			posAtDOM: (el: unknown) => 10 * (el as { n: number }).n, lineBlockAt: (pos: number) => ({ from: pos, to: pos + 9, top: 2 * pos, bottom: 2 * pos + 20 }),
		},
	} as unknown as InkOverlayPlugin;
	const till = (t: number) => { if (taskAt <= t) { now = Math.max(now, taskAt); taskAt = Infinity; frameOver(); } now = Math.max(now, t); };
	keepPictures(o, 5000);
	return {
		rows(at: number) { off = at; },
		frame(t: number, at = off) { till(t); off = at; nextFrame(); laidOut(); },
		pen(at: number, heard = at, busy = false) {
			if (busy) now = heard; else till(heard);
			const was = pane.scrollTop;
			Object.assign(router, { claimAt: at, claimY: 250 });
			pictureUnderPen(o);
			return pane.scrollTop - was;
		},
	};
}
describe("the glass is behind, and nobody tells of it", () => {
	it.each<[string, number[]]>([["and no frame comes after it", []], ["and the next frames begin as ever", [117, 133]]])("the rows jump by 32 px in one frame that the glass missed, %s, and are back as the pen comes: the page stays", (_, more) => {
		const a = app();
		a.frame(0); a.frame(100, -32);
		for (const t of more) a.frame(t);
		a.rows(0);
		expect(a.pen(140)).toBe(0);
	});
	it.each([[46, 35, 46], [46, 20, 0], [46, -5, 0], [-46, -35, -46], [500, 0, 0]])("the picture of 40 ms before asks for %d px and the one before it for %d: the page goes by %d", (last, one, by) => {
		const a = app();
		a.frame(0, -one); a.frame(100, -last); a.rows(0);
		expect(a.pen(140)).toBe(by);
	});
	it("a tenth of a second later the one before it is gone for certain: the page goes back", () => {
		const a = app();
		a.frame(0); a.frame(100, -32); a.rows(0);
		expect(a.pen(210)).toBe(32);
	});
	it("the app is busy from 101 ms to 400 ms, and the pen of 250 ms is heard then: back by all that the rows grew", () => {
		const a = app();
		a.frame(0, -9); a.frame(60, -9); a.frame(100, 0); a.rows(480);
		expect(a.pen(250, 400, true)).toBe(480);
	});
});

describe("the least way back", () => {
	it.each<[string, number[], number]>([["one", [-300], 0], ["the least of three, upwards", [-700, -680, -690], 1], ["the least of two, downwards", [40, 25], 1], ["one of them asks for nothing", [-700, 0.8], 1], ["two go in different directions", [-20, 30], -1], ["none", [], -1]])("%s", (_, ways, least) => { expect(leastOf(ways)).toBe(least); });
	const glide = (n: number) => [before, ...Array.from({ length: n }, (_, i) => picture(16 * i, 16 * i + 3, -11 * (i + 1)))];
	it("a page that glides, and the pen in the middle of it: it stands where it is painted last", () => { expect(back(glide(4), 60, -44)).toBe(0); });
	it("the glide leaps by 640 px behind a long task: right within the way of the frames the glass can have shown", () => {
		const went = back(glide(4), 60, -44 - 640);
		expect(went).toBe(-640);
	});
	it("rows grow by 124 px and the pen comes a ms before that is laid out: back to the picture before", () => { expect(back([before, picture(2, 5, 124)], 1, 124)).toBe(124); });
	it("the pen comes a ms after it: nobody knows whether that was seen, and it stands", () => { expect(back([before, picture(0, 3, 124)], 1, 124)).toBe(0); });
	it("the page has gone down by 30 px since the one, and up by 20 px since the other: it stands", () => { expect(back([picture(-500, -490, 20), picture(0, 3, -30)], 15, 0)).toBe(0); });
	it.each<[number, number[], boolean]>([[46, [46, 35], true], [46, [46, 20], false], [46, [46, -5], false], [-700, [-700, -720], true], [0, [0, -500], true]])("by %d px, where the glass can have shown pictures that ask for %j: no word is worse off: %s", (by, ways, is) => { expect(noWorse(by, ways)).toBe(is); });
	it("no certain picture: it stands", () => { expect(back([picture(0, 3, 124)], 15, 300)).toBe(0); });
});
