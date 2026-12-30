import { afterAll, beforeAll, expect, it } from "vitest";
import { holds, named, start, stop, zoomed, ZOOMS, type Case } from "./zoomLiftRig";

beforeAll(start, 180_000);
afterAll(stop);

const heading = { zoom: ZOOMS.to150, on: "a heading far from any block", by: "buttons" } as const;
for (const nth of [5, 6, 7, 8]) it(`${named({ ...heading, nth })}: the page is drawn, and the heading stays where it was`, ({ task }) => holds({ ...heading, nth }, task.meta), 120_000);

it("nothing about the note changes: its text, the selection, the focus and what can be undone", async () => {
	const { shown } = await zoomed({ ...heading, nth: 5, typed: 40, runOut: true });
	expect(shown.white).toBe(0);
	expect(shown.armed, "premise: the editor's loop was used up").toBe(false);
	expect(shown.since, "premise: the page had to be drawn").toBeGreaterThanOrEqual(1);
	expect(shown.before, "premise: the editor has the focus and one letter to undo").toMatchObject({ focus: true, undo: [1, 0] });
	expect(shown.after).toEqual(shown.before);
}, 120_000);

it("a scroll from elsewhere when the settle has used up its attempts is kept, and the page is drawn there", async () => {
	const { aim, end, shown } = await zoomed({ ...heading, late: 300 });
	expect(shown.late, "premise: the scroll came").toBe(0);
	expect(end.about, `the heading was at ${aim.y.toFixed(1)}; 300 px of scroll at 150 percent take it 450 px up`).toBeLessThan(aim.y - 400);
	expect(shown.white).toBe(0);
}, 120_000);

it("a line just outside the pane that was chosen and not drawn is drawn too: the page does not scroll into white", async () => {
	const { shown } = await zoomed({ zoom: ZOOMS.to200, on: "a paragraph far from any block", by: "buttons", runOut: true, scrollOn: [30, 12] });
	expect(shown.armed, "premise: the editor's loop was used up").toBe(false);
	expect(shown.white, "the pane itself").toBe(0);
	expect(shown.behind, "a line the editor chose to draw and did not").toBe(false);
	expect(shown.onWhite, "the most px white while the page scrolled on, 60 px on the screen a step").toBe(0);
}, 120_000);

const DRAWN: Case[] = [
	{ zoom: ZOOMS.to200, on: "a heading far from any block", by: "buttons" },
	{ zoom: ZOOMS.to150, on: "a heading far from any block", gap: 40 },
	{ zoom: ZOOMS.to200, on: "a table", gap: 40 },
	{ zoom: ZOOMS.out60, on: "a picture", gap: 40 },
];
for (const c of DRAWN) it(`${named(c)}: a page the settle left drawn is left alone`, async () => {
	const { shown } = await zoomed(c);
	expect(shown.white).toBe(0);
	expect(shown.since, "transactions since the settle ended").toBe(0);
}, 120_000);
