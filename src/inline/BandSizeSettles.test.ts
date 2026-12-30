import { describe, expect, it } from "vitest";
import { openRepaintRig, type RepaintRig } from "./overlayRig.testutil";
import type { InkOverlayPlugin } from "./InkOverlay";
import type { Band } from "./ScrollBand";

const MOST = 12;

interface Pane {
	wide: number;
	high: number;
	bar: number;
	dsf: number;
	outer: number;
	room: boolean;
	form: "zoom" | "transform";
}

interface Shown {
	step(zoom: number): number;
	repaint(): number;
	band(): Band;
	overlay: InkOverlayPlugin & Record<string, unknown>;
	painted(): boolean;
}

async function show(pane: Pane): Promise<Shown> {
	const rig: RepaintRig = await openRepaintRig(4, { onCommittedDraw: () => undefined, onPostDraw: () => undefined }, { sized: true, dpr: pane.dsf });
	const overlay = rig.overlay as unknown as Shown["overlay"];
	const real = overlay.handleResize as () => void;
	const box: Record<string, unknown> = { ...(overlay.container as unknown as Record<string, unknown>) };
	overlay.container = box as unknown as HTMLDivElement;
	const scroller = overlay.view.scrollDOM as unknown as Record<string, number>;
	const written = { left: 0, top: 0, width: 0, height: 0 };
	let zoom = 1, sizes = 0;
	const kept = (css: number): number => pane.form === "zoom"
		? Math.floor(css * zoom * pane.dsf * 64) / 64 / pane.dsf / zoom
		: Math.floor(css * pane.dsf * 64) / 64 / pane.dsf;
	const shown = (css: number): number => kept(css) * zoom * pane.outer;
	Object.assign(box, {
		setCssStyles: (styles: Record<string, string>) => {
			for (const key of ["left", "top", "width", "height"] as const) if (styles[key] !== undefined) written[key] = Number.parseFloat(styles[key]);
		},
		getBoundingClientRect: () => {
			const left = written.left * zoom * pane.outer, top = written.top * zoom * pane.outer, width = shown(written.width), height = shown(written.height);
			return { left, top, width, height, right: left + width, bottom: top + height };
		},
	});
	Object.defineProperties(box, {
		offsetWidth: { get: () => Math.round(kept(written.width)), configurable: true },
		offsetHeight: { get: () => Math.round(kept(written.height)), configurable: true },
	});
	const lay = (): void => {
		const scale = zoom * pane.outer;
		scroller.clientWidth = Math.round(pane.wide / scale) - pane.bar;
		scroller.clientHeight = Math.round(pane.high / scale) - pane.bar;
		scroller.scrollWidth = scroller.clientWidth + (pane.room ? 6000 : 0);
		scroller.scrollHeight = 100_000;
	};
	overlay.handleResize = function (this: InkOverlayPlugin) {
		if (++sizes > MOST) throw new Error("the sizes never end");
		real.call(this);
	};
	const repaint = (): number => {
		sizes = 0;
		try {
			overlay.repaint();
		} catch (e) {
			if (!(e instanceof Error && e.message === "the sizes never end")) throw e;
		}
		return sizes;
	};
	overlay.canvasMode = pane.room;
	overlay.cssScale = pane.outer;
	lay();
	repaint();
	return {
		step(next) {
			overlay.cssScale = overlay.cssScale / zoom * next;
			overlay.pinchScaleNow = next;
			zoom = next;
			lay();
			return repaint();
		},
		repaint,
		band: () => ({ ...overlay.band! }),
		overlay,
		painted: () => rig.canvases!.committed.painted,
	};
}

const OUT = Array.from({ length: 10 }, (_, i) => 0.8 ** (i + 1)).concat(0.1);
const BAR = [...OUT, ...Array.from({ length: 10 }, (_, i) => 0.1 * 1.25 ** (i + 1)), 1, 0.75, 0.5, 0.33, 1];
const percent = (zoom: number): string => (zoom * 100).toFixed(3);

async function walk(high: number, outer: number, room: boolean): Promise<string[]> {
	const wrong: string[] = [];
	for (const form of ["zoom", "transform"] as const) for (const dsf of [1, 2]) for (const [wide, bar] of [[1460, 0], [1460, 15], [940, 0]] as const) {
		const pane = await show({ wide, high, bar, dsf, outer, room, form });
		for (const zoom of BAR) {
			const sizes = pane.step(zoom);
			if (sizes > 1 || !pane.painted()) wrong.push(`${form} ${wide}x${high} bar ${bar} scale ${dsf} at ${percent(zoom)}: ${sizes > MOST ? "no end" : sizes + " sizes"}`);
		}
	}
	return wrong;
}

describe("the band's size settles in one pass below 100 percent", () => {
	for (const high of [1400, 1300]) for (const outer of [1, 0.8, 1.25]) for (const room of [true, false])
		it(`a pane ${high} px high, outer scale ${outer}, ${room ? "with" : "without"} room sideways`, async () => {
			expect(await walk(high, outer, room)).toEqual([]);
		});

	it("a note never zoomed under an outer scale below 1", async () => {
		const wrong: string[] = [];
		for (const outer of [0.9, 0.8, 0.7, 0.6]) for (const dsf of [1, 2]) for (let wide = 700; wide < 1500; wide += 40) {
			const pane = await show({ wide, high: 1400, bar: 15, dsf, outer, room: true, form: "zoom" });
			pane.overlay.band = null;
			const sizes = pane.repaint();
			if (sizes > 1) wrong.push(`${wide} wide, outer ${outer}, scale ${dsf}: ${sizes > MOST ? "no end" : sizes + " sizes"}`);
		}
		expect(wrong).toEqual([]);
	});

	it("a page that slides back leftward by more than 320 px, Infinite canvas off, in a pane 900 px high", async () => {
		const wrong: string[] = [];
		for (const form of ["zoom", "transform"] as const) for (const dsf of [1, 2]) for (const wide of [1460, 820]) for (const start of [-321, -500]) {
			const pane = await show({ wide, high: 900, bar: 15, dsf, outer: 1, room: true, form });
			pane.overlay.canvasMode = false;
			for (const zoom of BAR.filter((z) => z < 1)) {
				pane.overlay.bounceState = null;
				pane.step(zoom);
				pane.overlay.bounceState = { hold: {}, fromX: start, fromY: 0, startedAt: 0, raf: 0 };
				const sizes = pane.repaint();
				if (sizes !== 1) wrong.push(`${form} ${wide} wide, scale ${dsf}, from ${start} at ${percent(zoom)}: ${sizes > MOST ? "no end" : sizes + " sizes"}`);
			}
		}
		expect(wrong).toEqual([]);
	});

	const MARK = Array.from({ length: 36 }, (_, i) => 0.99868 + i * 1e-5);
	for (const [high, kind] of [[900, "in"], [1400, "a guard, it settled before too: in"]] as const) for (const outer of [1, 0.8])
		it(`the same slide at 99.868 to 99.903 percent of the screen, ${kind} a pane ${high} px high, outer scale ${outer}`, async () => {
			const wrong: string[] = [];
			for (const form of ["zoom", "transform"] as const) for (const dsf of [1, 2]) for (const wide of [1460, 1077, 700]) for (const start of [-330, -500]) {
				const pane = await show({ wide, high, bar: 15, dsf, outer, room: true, form });
				pane.overlay.canvasMode = false;
				for (const zoom of MARK.map((z) => z / outer)) {
					pane.overlay.bounceState = null;
					pane.step(1);
					pane.overlay.bounceState = { hold: {}, fromX: start, fromY: 0, startedAt: 0, raf: 0 };
					const sizes = pane.step(zoom);
					if (sizes > 2) wrong.push(`${form} ${wide} wide, scale ${dsf}, from ${start} at ${percent(zoom)}: ${sizes > MOST ? "no end" : sizes + " sizes"}`);
				}
			}
			expect(wrong).toEqual([]);
		});
});

describe("the band at 100 percent is the one it was before the zoom", () => {
	const slow = (from: number, to: number, by: number): number[] => {
		const out: number[] = [];
		for (let z = from; z < to; z *= 1 + by) out.push(z);
		return [...out, to];
	};
	const HOME: Array<[string, number[]]> = [
		["in steps under a thousandth", slow(0.9, 1, 0.0007)],
		["in one step", [0.9, 1]],
		["over the bar's steps", [0.8, 0.64, 0.512, 0.64, 0.8, 1]],
	];
	for (const [way, zooms] of HOME) for (const outer of [1, 1.25, 0.8])
		it(`home ${way}, outer scale ${outer}`, async () => {
			for (const form of ["zoom", "transform"] as const) for (const dsf of [1, 2]) for (const wide of [1460, 820, 333]) {
				const pane = await show({ wide, high: 1400, bar: 15, dsf, outer, room: true, form });
				const before = pane.band();
				for (const zoom of zooms) expect(pane.step(zoom), `${form} ${wide} wide, scale ${dsf}, at ${percent(zoom)}`).toBeLessThanOrEqual(2);
				const after = pane.band();
				expect({ width: after.width, height: after.height }, `${form} ${wide} wide, scale ${dsf}`).toEqual({ width: before.width, height: before.height });
			}
		});

	it("80 percent under an outer scale of 1.25 is 100 percent to the eye: the margin is 320 px, whole", async () => {
		const wrong: string[] = [];
		for (const form of ["zoom", "transform"] as const) for (const dsf of [1, 2]) for (let wide = 700; wide < 1500; wide += 20) {
			const pane = await show({ wide, high: 1400, bar: 15, dsf, outer: 1.25, room: true, form });
			for (const zoom of [0.8, 0.64, 0.8, ...slow(0.795, 0.8, 0.0003), 1, 0.8]) {
				const sizes = pane.step(zoom);
				if (sizes > 1) wrong.push(`${form} ${wide} wide, scale ${dsf} at ${percent(zoom)}: ${sizes > MOST ? "no end" : sizes + " sizes"}`);
				if (zoom !== 0.8) continue;
				const margin = (pane.band().height - pane.overlay.view.scrollDOM.clientHeight) / 2;
				if (margin !== 320) wrong.push(`${form} ${wide} wide, scale ${dsf}: a margin of ${margin}`);
			}
		}
		expect(wrong).toEqual([]);
	});
});
