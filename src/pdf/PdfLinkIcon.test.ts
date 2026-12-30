import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as obsidian from "obsidian";
import type { CameraState } from "../camera/coordinates";
import type { BBox, InkStroke } from "../ink/Stroke";
import type { PdfLinkData } from "../model/PageData";
import { attachButtonPoint } from "../inline/LassoTransform";
import { drawLinkButton, drawTags } from "./PdfInkLink";
import type { Attached, PdfInkController } from "./PdfInkController";
import type { PageBox } from "./PageMap";

class FakePath {
	constructor(readonly d: string) {}
}

let icon: { mockRestore(): void };
beforeAll(() => {
	icon = vi.spyOn(obsidian, "getIcon").mockImplementation((name) => name === "link" ? {
		querySelectorAll: () => [{ getAttribute: () => "M1 2L3 4" }],
	} as unknown as SVGSVGElement : null);
	vi.stubGlobal("Path2D", FakePath);
});
afterAll(() => {
	icon.mockRestore();
	vi.unstubAllGlobals();
});

type Drawn = { links: { side: number; x: number; y: number; line: number }[]; arcs: number[][] };

function recorder(): { ctx: CanvasRenderingContext2D; drawn: Drawn } {
	const drawn: Drawn = { links: [], arcs: [] };
	let t = { s: 1, x: 0, y: 0 };
	const stack: (typeof t)[] = [];
	const props: Record<string, unknown> = {};
	const calls: Record<string, (...a: unknown[]) => void> = {
		save: () => void stack.push({ ...t }),
		restore: () => void (t = stack.pop() ?? t),
		translate: (x, y) => void (t = { s: t.s, x: t.x + t.s * (x as number), y: t.y + t.s * (y as number) }),
		scale: (k) => void (t = { ...t, s: t.s * (k as number) }),
		arc: (x, y, r) => void drawn.arcs.push([t.x + t.s * (x as number), t.y + t.s * (y as number), t.s * (r as number)]),
		stroke: (path) => {
			if (path instanceof FakePath) drawn.links.push({ side: 24 * t.s, x: t.x + 12 * t.s, y: t.y + 12 * t.s, line: (props.lineWidth as number) * t.s });
		},
	};
	const ctx = new Proxy(props, {
		get: (o, k) => (typeof k === "string" && k in calls ? calls[k] : k in o ? o[k as string] : () => {}),
		set: (o, k, v) => {
			o[k as string] = v;
			return true;
		},
	}) as unknown as CanvasRenderingContext2D;
	return { ctx, drawn };
}

const round = (v: number) => Math.round(v * 1000) / 1000;
const roundAll = (d: Drawn) => ({
	links: d.links.map((l) => ({ side: round(l.side), x: round(l.x), y: round(l.y), line: round(l.line) })),
	arcs: d.arcs.map((a) => a.map(round)),
});

function controller(selected: readonly InkStroke[]): PdfInkController {
	return {
		root: null,
		documentId: () => null,
		identified: true,
		syntheticSources: () => false,
		inkReady: () => true,
		openingCarries: () => false,
		linkHost: () => ({}),
		selectionPage: 1,
		selected,
		lassoPts: [],
		dragFrom: null,
		rotated: new Set<number>(),
		viewTurn: () => 0,
		bandBoxFor: () => ({ left: 0, top: 0, width: 600, height: 800 }),
		pageSize: new Map([[1, { wPt: 600, hPt: 800 }]]),
	} as unknown as PdfInkController;
}

const BOUNDS: BBox = { x: 100, y: 120, width: 80, height: 40 };
const STROKE = { id: "s1", bbox: BOUNDS } as unknown as InkStroke;
const PAGE: PageBox = { pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800 };

describe("the PDF link button and tag draw Obsidian's link icon at the notes' sizes", () => {
	for (const zoom of [1, 2]) {
		it(`the round link button under a lasso selection draws the link symbol, 16 css px across in its middle, no rings, zoom ${zoom}`, () => {
			const cam: CameraState = { x: 0, y: 0, zoom };
			const { ctx, drawn } = recorder();
			drawLinkButton(controller([STROKE]), ctx, PAGE, cam, BOUNDS);
			const c = attachButtonPoint(BOUNDS, zoom);
			expect(roundAll(drawn), `button at zoom ${zoom}`).toEqual({
				links: [{ side: 16, x: round(c.x * zoom), y: round(c.y * zoom), line: round(2 * 16 / 24) }],
				arcs: [[round(c.x * zoom), round(c.y * zoom), 13]],
			});
		});

		it(`the tag on linked PDF ink draws the link symbol at the pin's size: 9 css px across, centred 9 px up and left of the ink, line 1 css px, no rings, zoom ${zoom}`, () => {
			const cam: CameraState = { x: 0, y: 0, zoom };
			const { ctx, drawn } = recorder();
			const links: PdfLinkData[] = [{ id: "l1", page: 1, strokeIds: ["s1"] } as unknown as PdfLinkData];
			drawTags(controller([]), {} as Attached, ctx, cam, 1, [STROKE], links, [1, 0, 0, 1, 0, 0]);
			expect(roundAll(drawn), `tag at zoom ${zoom}`).toEqual({
				links: [{ side: 9, x: BOUNDS.x * zoom - 9, y: BOUNDS.y * zoom - 9, line: 1 }],
				arcs: [],
			});
		});
	}
});
