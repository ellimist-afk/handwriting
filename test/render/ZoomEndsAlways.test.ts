import { afterAll, beforeAll, expect, it } from "vitest";
import { holds, named, start, stop, zoomed, ZOOMS, type Case } from "./zoomLiftRig";

beforeAll(start, 180_000);
afterAll(stop);

const BY = ["buttons", "fingers", "wheel"] as const;
const at = (by: typeof BY[number]): Case => ({ zoom: ZOOMS.to200, on: "a paragraph far from any block", by, gap: by === "fingers" ? 40 : undefined, canvas: by === "wheel" });
for (const by of BY) for (const restless of [1, 3]) {
	const c: Case = { ...at(by), restless };
	it(`${named(c)}, the editor's loop given up ${restless === 1 ? "once" : `${restless} times`} before it came to the zoom's own measure: it stays where it was`, ({ task }) => holds(c, task.meta), 120_000);
}
const again = (by: typeof BY[number]): Case => ({ ...at(by), nth: 8, canvas: true, runOut: 30 });
for (const by of BY) it(`${named(again(by))}, the editor's loop used up 30 times in a row once the zoom has ended: it stays where it was, and drawn`, ({ task }) => holds(again(by), task.meta), 120_000);

it("a wheel step then keeps its scroll, and the line is looked after no more", async ({ task }) => {
	const { aim, end, shown } = await zoomed({ ...again("buttons"), next: "a wheel step", nextIn: 2 });
	Object.assign(task.meta, { lift: { stepped: end.stepped, stood: end.stood, about: end.about, behind: shown.behind, white: shown.white } });
	expect(Math.abs(end.stepped), "premise: it scrolled the page").toBeGreaterThan(50);
	expect(Math.abs(end.stood + end.stepped - aim.y), "premise: the line was still looked after, off its place, when it came").toBeGreaterThan(50);
	expect(Math.abs(end.about - end.stood), `the point was at ${end.stood.toFixed(1)} after the step and is at ${end.about.toFixed(1)}`).toBeLessThanOrEqual(3);
	expect({ white: shown.white, behind: shown.behind }).toEqual({ white: 0, behind: false });
}, 120_000);
it("a pen down then: nothing is drawn or scrolled under it, nor is the line put back after the lift", async ({ task }) => {
	const { aim, end, shown } = await zoomed({ ...again("buttons"), typed: 40, next: "the pen down", nextIn: 2 });
	Object.assign(task.meta, { lift: { ...end.under, aim: aim.y, stood: end.stood, about: end.about, white: shown.white } });
	expect(end.under?.down, "premise: the contact is ours").toBe(true);
	expect(Math.abs(end.stood - aim.y), "premise: the line was still looked after, off its place, when the pen came").toBeGreaterThan(50);
	expect({ asked: end.under!.asked, scrolled: end.under!.scrolled }, "while the pen is down").toEqual({ asked: 0, scrolled: 0 });
	expect(Math.abs(end.about - end.stood), "after the lift the page stands where the stroke was drawn").toBeLessThanOrEqual(3);
	expect({ white: shown.white, behind: shown.behind }, "a second later").toEqual({ white: 0, behind: false });
}, 120_000);
