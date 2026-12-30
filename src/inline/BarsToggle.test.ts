import { describe, expect, it } from "vitest";
import { normalizeBarsRestore } from "./BarsToggle";

describe("normalizeBarsRestore", () => {
	it("keeps a well-formed pair", () => {
		expect(normalizeBarsRestore({ penTools: "show", noteZoomControls: "hide" })).toEqual({ penTools: "show", noteZoomControls: "hide" });
	});

	it("reads anything else in data.json as nothing remembered", () => {
		for (const raw of [undefined, null, 3, "auto", {}, { penTools: "show" }, { penTools: "big", noteZoomControls: "auto" }]) {
			expect(normalizeBarsRestore(raw), JSON.stringify(raw)).toBeNull();
		}
	});

	it("keeps an Auto pair, the value the split command still carries through", () => {
		expect(normalizeBarsRestore({ penTools: "auto", noteZoomControls: "auto" })).toEqual({ penTools: "auto", noteZoomControls: "auto" });
	});
});
