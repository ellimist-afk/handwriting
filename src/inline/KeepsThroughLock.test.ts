import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGES, CASES, runCase, startDevices, stopDevices, TAKES } from "./cutTwiceRig.test.util";

beforeEach(() => {
	vi.useFakeTimers();
	startDevices();
});
afterEach(stopDevices);

describe.each(CASES)("$name", (c) => {
	for (const road of ["a lock lifts, in the file", "a lock lifts, drawn here"] as const) for (const age of AGES) for (const takes of TAKES) {
		if (age === "after the second cut" && !c.last) continue;
		it(`${road}, the other copy's file ${age}, its eraser took ${takes}`, async () => {
			const done = await runCase(c, road, age, takes);
			if (!done) return;
			const { d, book } = done;
			expect(book.check(d.strokes()).lost, "gone from the screen").toEqual([]);
			expect(book.check(d.saved()).lost, "gone from the file").toEqual([]);
		});
	}
});
