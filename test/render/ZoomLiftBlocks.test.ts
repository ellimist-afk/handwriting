import { afterAll, beforeAll, it } from "vitest";
import { holds, named, start, stop, ZOOMS, type Case, type On } from "./zoomLiftRig";

beforeAll(start, 180_000);
afterAll(stop);

const KINDS: On[] = ["a table", "a callout", "a picture", "a handwriting block", "a handwriting block over a line", "the line under a handwriting block"];
const { to90, to100, to150, to200, out60 } = ZOOMS;
const REST: Partial<Record<On, number>> = { "a callout": 10, "a handwriting block over a line": 10, "the line under a handwriting block": 12 };
const CASES: Case[] = [
	...KINDS.flatMap(on => [to90, to150, out60].map(zoom => ({ zoom, on, gap: 40, rest: REST[on] }))),
	{ zoom: to90, on: "the line under a handwriting block", nth: 2, gap: 40, rest: REST["the line under a handwriting block"], jump: 28 },
	...(["a table", "a callout"] as const).flatMap(on => [to150, out60].flatMap(zoom => (["top", "last"] as const).map(row => ({ zoom, on, row, gap: 40 })))),
	...(["top", "middle", "last"] as const).flatMap(row => [to150, out60].map(zoom => ({ zoom, on: "a table" as const, row, rows: 100, gap: 40 }))),
	...[to90, to150, out60].map(zoom => ({ zoom, on: "a picture" as const, ink: true, gap: 40 })),
	...(["a table", "a callout"] as const).flatMap(on => [to100, to200].map(zoom => ({ zoom, on }))),
	...(["a table", "a callout", "a picture"] as const).flatMap(on => [to100, to150].map(zoom => ({ zoom, on, gap: 40, end: true }))),
	...(["a table", "a callout"] as const).map(on => ({ zoom: to150, on, gap: 40, canvas: true })),
	...(["a table", "a picture", "the line under a handwriting block"] as const).flatMap(on => [to150, out60].map(zoom => ({ zoom, on, by: "buttons" as const }))),
	...(["a table", "a picture"] as const).map(on => ({ zoom: to150, on, by: "wheel" as const })),
];
for (const c of CASES) it(`${named(c)}: it stays where it was`, ({ task }) => holds(c, task.meta), 120_000);
