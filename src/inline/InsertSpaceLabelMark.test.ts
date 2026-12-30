import { describe, expect, it } from "vitest";
import { InsertSpaceRows, strokeIdsBelow } from "./InsertSpace";
import { InkOverlayPlugin } from "./InkOverlay";
import { computeBBox, type InkPoint, type InkStroke } from "../ink/Stroke";

const pt = (x: number, y: number): InkPoint => ({ x, y, pressure: 0.5, t: 0 });
const stroke = (id: string, points: InkPoint[]): InkStroke =>
	({ id, tool: "pen", color: "#000", width: 2, points, bbox: computeBBox(points, 0), createdAt: 0 });

const title = [0, 1, 2, 3].map(i => stroke(`title-${i}`, [pt(50 + i * 24, 40), pt(56 + i * 24, 80), pt(62 + i * 24 + 6, 60)]));
const figure = [
	stroke("fig-top", [pt(0, 100), pt(300, 100)]),
	stroke("fig-right", [pt(300, 100), pt(300, 400)]),
	stroke("fig-bottom", [pt(300, 400), pt(0, 400)]),
	stroke("fig-left", [pt(0, 400), pt(0, 100)]),
	stroke("fig-diag", [pt(0, 100), pt(300, 400)]),
];
const body = [0, 1, 2, 3, 4].map(i => stroke(`body-${i}`, [pt(i * 10, 592), pt(i * 10 + 2, 600), pt(i * 10 + 6, 596)]));
const figureIds = figure.map(s => s.id);

describe("a label above a drawing is not a mark of it", () => {
	it("1: with body text on the page, a divider between title and figure moves the figure only", () => {
		const page = [...title, ...figure, ...body];
		const cache = new InsertSpaceRows();
		cache.letterPx = 24;
		const rows = cache.get(page);
		expect(rows.find(r => r.ids.includes("title-0"))!.ids.some(id => id.startsWith("fig")), "the title is a row of its own").toBe(false);
		expect(strokeIdsBelow(page, 90, rows).filter(id => !id.startsWith("body"))).toEqual(figureIds);
	});

	it("2: title and figure alone, the editor's letter size handed in: the figure moves, the title stays", () => {
		const page = [...title, ...figure];
		const cache = new InsertSpaceRows();
		cache.letterPx = 24;
		expect(strokeIdsBelow(page, 90, cache.get(page))).toEqual(figureIds);
	});

	it("3: a dot alone above its stem, the letter size handed in, still goes with the stem", () => {
		const page = [stroke("i-stem", [pt(30, 88), pt(30, 100)]), stroke("i-dot", [pt(30, 81), pt(31, 82)])];
		const cache = new InsertSpaceRows();
		cache.letterPx = 24;
		const row = cache.get(page).find(r => r.ids.includes("i-stem"))!;
		expect([...row.ids].sort()).toEqual(["i-dot", "i-stem"]);
		const moved = new Set(strokeIdsBelow(page, 85, cache.get(page)));
		expect(moved.has("i-dot")).toBe(moved.has("i-stem"));
	});

	it("4: the plugin's preview hands its line height in: title and figure alone, the figure moves", () => {
		const page = [...title, ...figure];
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		Object.assign(overlay, {
			view: { defaultLineHeight: 36, state: { doc: { length: 0 } } },
			scale: 1.5,
			spacePreview: null,
			strokesHere: () => page,
			spaceGroups: () => undefined,
		});
		const preview = overlay.previewSpace({ y: 90, from: 0, lineHeight: 24 });
		expect(overlay.spaceRowsCache.letterPx, "the editor's line height in note units").toBe(24);
		expect(preview.moving).toEqual(figureIds);
		expect([...preview.staying].filter(id => id.startsWith("title")), "no title stroke is split off a row").toEqual([]);
	});

	it("5: a letter size handed in after a read reads the rows again", () => {
		const page = [...title, ...figure];
		const cache = new InsertSpaceRows();
		const before = cache.get(page);
		expect(strokeIdsBelow(page, 90, before), "premise: with no letter size the title is the figure's mark").toEqual(
			expect.arrayContaining([...figureIds, "title-0"]));
		cache.letterPx = 24;
		const after = cache.get(page);
		expect(strokeIdsBelow(page, 90, after)).toEqual(figureIds);
		cache.letterPx = 25;
		expect(cache.get(page), "a change of under a tenth reads nothing again").toBe(after);
	});
});
