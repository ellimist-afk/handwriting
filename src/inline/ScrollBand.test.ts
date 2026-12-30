import { describe, expect, it } from "vitest";
import {
	BAND_MARGIN_MAX,
	BAND_MARGIN_MIN,
	Band,
	BandViewport,
	bandCovers,
	bandFor,
	bandMargin,
	bandMarginMax,
	bandMarginMin,
	bandNeedsMove,
} from "./ScrollBand";
import { MAX_BACKING_AREA, backingScale } from "./ZoomScale";

function viewport(over: Partial<BandViewport> = {}): BandViewport {
	return {
		scrollLeft: 0,
		scrollTop: 0,
		clientWidth: 800,
		clientHeight: 900,
		scrollWidth: 800,
		scrollHeight: 20000,
		...over,
	};
}

describe("bandMargin", () => {
	it("scales with the viewport, between a floor and a ceiling", () => {
		expect(bandMargin(900)).toBe(225);
		expect(bandMargin(200)).toBe(BAND_MARGIN_MIN);
		expect(bandMargin(4000)).toBe(BAND_MARGIN_MAX);
	});

	it("lifts the ceiling by the zoom so the margin stays the same share of the screen", () => {
		expect(bandMargin(900)).toBe(225);
		expect(bandMargin(9000, 0.1)).toBe(2250);
		expect(bandMargin(9000, 0.1) * 0.1).toBe(bandMargin(900));
		expect(bandMargin(20000, 0.1)).toBe(BAND_MARGIN_MAX / 0.1);
	});

	it("changes nothing at 1.0 or without a scale", () => {
		for (const h of [200, 900, 4000]) {
			expect(bandMargin(h, 1)).toBe(bandMargin(h));
		}
		expect(bandMargin(200)).toBe(BAND_MARGIN_MIN);
		expect(bandMargin(900)).toBe(225);
		expect(bandMargin(4000)).toBe(BAND_MARGIN_MAX);
		expect(bandMargin(900, 0)).toBe(bandMargin(900));
		expect(bandMargin(900, -1)).toBe(bandMargin(900));
	});

	it("a zoomed-out band survives a flick that would have re-pinned it", () => {
		const v = viewport({ clientWidth: 8000, clientHeight: 9000, scrollWidth: 60000, scrollHeight: 200000, scrollLeft: 20000, scrollTop: 20000, scale: 0.1 });
		const band = bandFor(v);
		const flick = { ...v, scrollLeft: v.scrollLeft + 900, scrollTop: v.scrollTop + 900 };
		expect(bandNeedsMove(band, flick)).toBe(false);
		expect(bandCovers(band, flick)).toBe(true);
		const oldBand = bandFor({ ...v, scale: undefined });
		expect(bandNeedsMove(oldBand, { ...flick, scale: undefined })).toBe(true);
	});
});

describe("bandFor", () => {
	it("puts a margin above and below the viewport", () => {
		const b = bandFor(viewport({ scrollTop: 5000 }));
		expect(b.top).toBe(5000 - 225);
		expect(b.height).toBe(900 + 450);
	});

	it("never extends past the end of the content", () => {
		const v = viewport({ scrollTop: 19100, scrollHeight: 20000 });
		const b = bandFor(v);
		expect(b.top + b.height).toBeLessThanOrEqual(v.scrollHeight);
		expect(bandCovers(b, v)).toBe(true);
	});

	it("covers the last row when the scroller sits past its rounded end", () => {
		const v = viewport({ scrollTop: 19100.6, scrollHeight: 20000, clientHeight: 900 });
		expect(bandCovers(bandFor(v), v)).toBe(true);
	});

	it("covers the last column when scrolled fully right", () => {
		const v = viewport({ scrollWidth: 3000, scrollLeft: 2200.4, clientWidth: 800 });
		expect(bandCovers(bandFor(v), v)).toBe(true);
	});

	it("never hangs below the content, however stale the viewport looks", () => {
		const v = viewport({ scrollTop: 19500, clientHeight: 2400, scrollHeight: 20000 });
		const b = bandFor(v);
		expect(b.top + b.height).toBeLessThanOrEqual(v.scrollHeight + 1);
	});

	it("does the same sideways", () => {
		const v = viewport({ scrollLeft: 2900, clientWidth: 2000, scrollWidth: 3000 });
		const b = bandFor(v);
		expect(b.left + b.width).toBeLessThanOrEqual(v.scrollWidth + 1);
	});

	it("hangs above the origin rather than shrinking, on a short note", () => {
		const v = viewport({ clientHeight: 900, scrollHeight: 900 });
		const b = bandFor(v);
		expect(b.height).toBe(900 + 450);
		expect(b.top).toBe(900 - 1350);
		expect(bandCovers(b, v)).toBe(true);
	});

	it("keeps its height when the document grows or shrinks", () => {
		const tall = bandFor(viewport({ scrollTop: 300, scrollHeight: 90000 }));
		const short = bandFor(viewport({ scrollTop: 300, scrollHeight: 4000 }));
		expect(tall.height).toBe(short.height);
	});

	it("spends horizontal margin only when there is sideways scroll", () => {
		expect(bandFor(viewport()).width).toBe(800);
		const wide = bandFor(viewport({ scrollWidth: 3000, scrollLeft: 500 }));
		expect(wide.width).toBe(800 + 450);
		expect(wide.left).toBe(500 - 225);
	});

	it("reports an empty band for a zero-size editor", () => {
		expect(bandFor(viewport({ clientWidth: 0, clientHeight: 0 }))).toEqual({
			left: 0,
			top: 0,
			width: 0,
			height: 0,
		});
	});
});

describe("bandNeedsMove", () => {
	it("leaves the band alone for small scrolls", () => {
		const v = viewport({ scrollTop: 5000 });
		const band = bandFor(v);
		expect(bandNeedsMove(band, { ...v, scrollTop: 5060 })).toBe(false);
	});

	it("moves once the viewport eats into the slack", () => {
		const v = viewport({ scrollTop: 5000 });
		const band = bandFor(v);
		expect(bandNeedsMove(band, { ...v, scrollTop: 5200 })).toBe(true);
	});

	it("stops asking at the end of the document", () => {
		const v = viewport({ scrollTop: 19100, scrollHeight: 20000 });
		expect(bandNeedsMove(bandFor(v), v)).toBe(false);
	});

	it("stops asking at the top of the document", () => {
		const v = viewport({ scrollTop: 0 });
		expect(bandNeedsMove(bandFor(v), v)).toBe(false);
	});

	it("ignores the sub-pixel wobble at the end of a document", () => {
		const v = viewport({ scrollTop: 19100, scrollHeight: 20000 });
		const band = bandFor(v);
		for (const drift of [0.1, 0.4, 0.6, 0.9, -0.3, -0.8]) {
			expect(bandNeedsMove(band, { ...v, scrollTop: 19100 + drift })).toBe(false);
		}
	});

	it("always takes a size change", () => {
		const v = viewport();
		const band = bandFor(v);
		expect(bandNeedsMove(band, { ...v, clientHeight: 600 })).toBe(true);
		expect(bandNeedsMove(band, { ...v, clientWidth: 0, clientHeight: 0 })).toBe(true);
	});

	it("has nothing to say once the editor is already empty", () => {
		const dead = viewport({ clientWidth: 0, clientHeight: 0 });
		expect(bandNeedsMove(bandFor(dead), dead)).toBe(false);
	});
});

describe("the invariant: a checked scroll position is always covered", () => {
	function sweep(steps: number[], v0: BandViewport): void {
		let band: Band | null = null;
		let scrollTop = 0;
		for (const step of steps) {
			scrollTop = Math.max(0, Math.min(v0.scrollHeight - v0.clientHeight, scrollTop + step));
			const v = { ...v0, scrollTop };
			if (bandNeedsMove(band, v)) band = bandFor(v);
			expect(band).not.toBeNull();
			if (band && !bandCovers(band, v)) {
				throw new Error(`uncovered at scrollTop=${scrollTop}: band=${JSON.stringify(band)}`);
			}
		}
	}

	it("holds through a slow read-speed scroll", () => {
		sweep(Array.from({ length: 400 }, () => 8), viewport());
	});

	it("holds through a hard fling (113px per frame, hardware-measured)", () => {
		sweep(Array.from({ length: 300 }, () => 113), viewport());
	});

	it("holds through direction reversals", () => {
		const steps: number[] = [];
		for (let i = 0; i < 200; i++) steps.push(i % 2 === 0 ? 240 : -180);
		sweep(steps, viewport());
	});

	it("holds when a single jump crosses the whole band", () => {
		sweep([9000, -9000, 4321, -1, 15000], viewport());
	});

	it("holds against the ends of a short document", () => {
		sweep([200, 200, 200, -600, 50], viewport({ scrollHeight: 1200 }));
	});

	it("holds while scrolling sideways too", () => {
		const v0 = viewport({ scrollWidth: 4000 });
		let band: Band | null = null;
		for (let scrollLeft = 0; scrollLeft <= 3200; scrollLeft += 97) {
			const v = { ...v0, scrollLeft: Math.min(scrollLeft, v0.scrollWidth - v0.clientWidth) };
			if (bandNeedsMove(band, v)) band = bandFor(v);
			if (band && !bandCovers(band, v)) {
				throw new Error(`uncovered at scrollLeft=${v.scrollLeft}`);
			}
		}
	});
});

describe("band cost below the zoom floor", () => {
	const PANE_W = 1397.5;
	const PANE_H = 800;
	const DPR = 2;

	function at(scale: number): { margin: number; band: Band; backingPx: number } {
		const v = viewport({
			clientWidth: PANE_W / scale,
			clientHeight: PANE_H / scale,
			scrollWidth: 60000 / scale,
			scrollHeight: 200000 / scale,
			scale,
		});
		const band = bandFor(v);
		const b = backingScale(DPR, scale, band.width, band.height);
		return { margin: bandMargin(v.clientHeight, scale), band, backingPx: Math.round(band.width * b) * Math.round(band.height * b) };
	}

	it("costs the same at 0.019 as at 1.0, and stays inside the per-canvas cap", () => {
		const fit = at(0.019176);
		const one = at(1);
		expect(fit.margin * 0.019176).toBeCloseTo(one.margin, 0);
		expect(fit.band.width * 0.019176).toBeCloseTo(one.band.width, 0);
		expect(fit.band.height * 0.019176).toBeCloseTo(one.band.height, 0);
		expect(fit.backingPx / one.backingPx).toBeCloseTo(1, 1);
		expect(fit.backingPx).toBeLessThan(MAX_BACKING_AREA);
		expect(one.backingPx).toBeLessThan(MAX_BACKING_AREA);
	});

	it("the ceiling, not the fraction, is what a tall pane meets - at every scale alike", () => {
		expect(bandMargin(2000, 1)).toBe(BAND_MARGIN_MAX);
		expect(bandMargin(2000 / 0.019176, 0.019176)).toBeCloseTo(BAND_MARGIN_MAX / 0.019176, 0);
	});
});

describe("the band margin above 1.0", () => {
	const SHORT = 300, MID = 1192, TALL = 2000;
	const client = (screen: number, scale: number) => Math.round(screen / scale);

	it("is the 100% margin on screen at every zoom, within half a scroller px", () => {
		for (const screen of [SHORT, MID, TALL]) {
			const atOne = bandMargin(screen);
			for (const scale of [1, 2, 4, 6, 8]) {
				const m = bandMargin(client(screen, scale), scale);
				expect(Math.abs(m - atOne / scale), `screen ${screen} at ${scale}: margin ${m}, want ${atOne / scale}`).toBeLessThanOrEqual(0.5);
			}
		}
		expect(bandMargin(client(SHORT, 8), 8)).toBe(15);
		expect(bandMargin(client(TALL, 8), 8)).toBe(40);
	});

	it("does not move at or below 1.0", () => {
		expect(bandMargin(400, 0.5)).toBe(BAND_MARGIN_MIN);
		expect(bandMargin(1800, 0.5)).toBe(450);
		expect(bandMargin(4000, 0.5)).toBe(BAND_MARGIN_MAX / 0.5);
		for (const h of [200, 900, 4000]) expect(bandMargin(h, 1)).toBe(bandMargin(h));
	});

	it("keeps the band box on whole px at zooms that do not divide the floor or the ceiling, below 1.0 too", () => {
		for (const scale of [0.1342, 0.33, 0.75, 0.966, 0.993, 1.5625, 3, 5.96, 7]) for (const screen of [SHORT, TALL]) {
			const cw = client(834, scale), ch = client(screen, scale);
			const v = viewport({ clientWidth: cw, clientHeight: ch, scrollWidth: cw * 3, scrollHeight: 100000, scrollTop: 1000.37, scrollLeft: 10.5, scale });
			const band = bandFor(v), m = bandMargin(ch, scale);
			expect(Number.isInteger(m), `margin ${m} at ${scale}, screen ${screen}`).toBe(true);
			expect(Number.isInteger(band.width) && Number.isInteger(band.height), `band ${band.width} x ${band.height} at ${scale}, screen ${screen}`).toBe(true);
		}
	});

	it("gives the same margin at the zoom steps and a hair either side of them", () => {
		for (const scale of [2, 4, 6, 8]) for (const screen of [SHORT, TALL]) {
			const ch = client(screen, scale), m = bandMargin(ch, scale);
			expect(bandMargin(ch, scale * (1 + 1e-6)), `${scale} + 1e-6, screen ${screen}`).toBe(m);
			expect(bandMargin(ch, scale * (1 - 1e-6)), `${scale} - 1e-6, screen ${screen}`).toBe(m);
		}
	});

	function flingMoves(screen: number, scale: number): number {
		const cw = client(834, scale), ch = client(screen, scale), top = 5000 / scale;
		let v = viewport({ clientWidth: cw, clientHeight: ch, scrollWidth: cw, scrollHeight: 400000 / scale, scrollTop: top, scale });
		let band = bandFor(v), moves = 0;
		for (let i = 1; i <= 30; i++) {
			v = { ...v, scrollTop: top + (300 / scale) * i / 30 };
			if (bandNeedsMove(band, v)) { band = bandFor(v); moves++; }
		}
		return moves;
	}

	it("moves the band no more often during a fling at 600% or 800% than at 100%", () => {
		for (const screen of [SHORT, MID, TALL]) {
			const one = flingMoves(screen, 1);
			expect(one, `premise: a 300 px fling moves the band at 100% (screen ${screen})`).toBeGreaterThan(0);
			for (const scale of [6, 8]) {
				const n = flingMoves(screen, scale);
				// eslint-disable-next-line no-console
				console.log(`BAND FLING screen ${screen} scale ${scale}: ${n} moves, ${one} at 100%`);
				expect(n, `screen ${screen} at ${scale}`).toBeLessThanOrEqual(one);
			}
		}
	});
});

describe("the band margin under an outer CSS scale", () => {
	it("at outer 1.25 and a pinch at or below 100%, is the base margin", () => {
		for (const pinch of [1, 0.9, 0.8]) {
			const s = 1.25 * pinch;
			expect([bandMargin(320, s, pinch), bandMargin(1120, s, pinch), bandMargin(4000, s, pinch), bandMarginMax(s, pinch), bandMarginMin(s, pinch)], `pinch ${pinch}`)
				.toEqual([120, 280, 320, 320, 120]);
		}
		expect(bandMargin(4000, 1.25 * 0.5, 0.5)).toBe(512);
	});

	it("at outer 1.25 and a pinch of 2, divides by the pinch: half the 100% margin", () => {
		expect([bandMarginMax(2.5, 2), bandMarginMin(2.5, 2), bandMargin(4000, 2.5, 2), bandMargin(560, 2.5, 2)]).toEqual([160, 60, 160, 140]);
	});

	it("places and keeps the band by the pinch: bandFor and bandNeedsMove at outer 1.25, pinch 1", () => {
		const v = viewport({ clientHeight: 1120, scrollTop: 5000, scale: 1.25, pinch: 1 });
		const band = bandFor(v);
		expect([band.top, band.height], "a margin of 280 each way, the base's").toEqual([4720, 1680]);
		expect(bandNeedsMove(band, { ...v, scrollTop: 5145 })).toBe(true);
		expect(bandNeedsMove(band, { ...v, scrollTop: 5135 }), "control: 145 px left, outside the slack").toBe(false);
	});

	it("control: a caller that reports no pinch, or an outer scale at or below 1, gets the margin divided by the whole scale", () => {
		expect([bandMarginMax(2), bandMarginMax(8), bandMarginMin(8), bandMarginMax(0.5)]).toEqual([160, 40, 15, 640]);
		for (const [s, p] of [[2, 2], [8, 8], [1.6, 2], [0.88, 1.1], [0.5, 0.5]]) for (const h of [300, 1120, 4000])
			expect(bandMargin(h, s, p), `scale ${s} pinch ${p}, client ${h}`).toBe(bandMargin(h, s));
	});
});
