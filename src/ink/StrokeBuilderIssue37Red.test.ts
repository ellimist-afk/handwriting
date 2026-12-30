import { describe, expect, it } from "vitest";

import { StrokeBuilder } from "./StrokeBuilder";

function builder(): StrokeBuilder {
	const value = new StrokeBuilder("pen", "#377dff", 2);
	value.start(1000);
	return value;
}

describe("issue 37: a mid-stroke pressure dip inside one contact", () => {
	it("keeps one stroke with every sample when pressure dips to 0.01 for 10 ms over 5 px and recovers to 0.3", () => {
		const value = builder();
		value.add(0, 0, 0.3, 1000);
		value.add(2, 0, 0.3, 1006);
		value.add(4, 0, 0.01, 1010);
		value.add(7, 0, 0.01, 1016);
		value.add(10, 0, 0.3, 1020);
		value.add(14, 0, 0.3, 1026);

		const strokes = value.finishReleaseFiltered();

		expect(strokes).toHaveLength(1);
		expect(strokes[0]!.points.map((point) => point.x)).toEqual([0, 2, 4, 7, 10, 14]);
	});
});
