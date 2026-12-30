import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inkOf, LINE, middleOf, NEW, otherDevice, ROADS, startDevices, startOn, stopDevices, textWith, yAt } from "./cutTwiceRig.test.util";

beforeEach(() => {
	vi.useFakeTimers();
	startDevices();
});
afterEach(stopDevices);

const ANCHOR_HERE = { line: 3, top: 80.12345, y: 97, key: 77, width: 700, fontPx: 16, above: 5 };
const ANCHOR_THERE = { line: 5, top: 80.12345, y: 97, key: 90, width: 640, fontPx: 16, above: 7 };

for (const kind of ["flat", "pen", "slope", "still", "few", "two"] as const) for (const anchored of [false, true]) for (const road of ROADS) for (const old of ["empty", "with a stroke of its own"] as const) for (const how of ["cut", "whole"] as const) {
	it(`${kind}, ${anchored ? "at a line of the text" : "no anchor"}, ${road}, the other version ${old}, the paste ${how}`, async () => {
		const main = inkOf(kind, "line", LINE);
		delete main.lineAnchor;
		if (anchored) main.lineAnchor = { ...ANCHOR_HERE, y: main.bbox.y };
		const d = await startOn(road, [main]);
		for (const x of [300, 100]) {
			d.erase(x, yAt(main, x));
			await d.land();
		}
		const middle = structuredClone(middleOf(d.strokes())), before = d.strokes().map((s) => s.id);
		expect(before.length, "premise: three pieces, saved").toBe(3);

		const there = await otherDevice(d.id, textWith(d.id, d.bytes(), old === "empty" ? [] : [inkOf("flat", "theirs", NEW, 40)]));
		const [pasted] = await there.paste([middle], anchored ? ANCHOR_THERE : undefined);
		if (how === "cut") expect((await there.cut(pasted!.id, 201)).length, "premise: the paste is in two").toBe(2);
		await d.meet(there.bytes());

		expect(d.strokes().filter((s) => !before.includes(s.id) && s.createdAt === LINE).length, "premise: the paste of the other device is shown").toBe(how === "cut" ? 2 : 1);
		expect(d.strokes().some((s) => s.id === middle.id), "the middle piece of this note stands on the screen").toBe(true);
		expect(d.saved().some((s) => s.id === middle.id), "the middle piece of this note stands in the file").toBe(true);
	});
}
