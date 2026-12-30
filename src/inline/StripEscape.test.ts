import { describe, expect, it } from "vitest";
import { stripEscapeVerdict } from "./StripEscape";

describe("stripEscapeVerdict", () => {
	it("ignores anything but Escape", () => {
		expect(
			stripEscapeVerdict({ key: "a", defaultPrevented: false, anyOpen: true, ownsTarget: true })
		).toBe("ignore");
	});

	it("ignores an Escape already consumed upstream", () => {
		expect(
			stripEscapeVerdict({
				key: "Escape",
				defaultPrevented: true,
				anyOpen: true,
				ownsTarget: true,
			})
		).toBe("ignore");
	});

	it("ignores Escape when nothing is open - today's behaviour, exact", () => {
		expect(
			stripEscapeVerdict({
				key: "Escape",
				defaultPrevented: false,
				anyOpen: false,
				ownsTarget: true,
			})
		).toBe("ignore");
	});

	it("closes and consumes when a pop is open in the strip's OWN pane", () => {
		expect(
			stripEscapeVerdict({
				key: "Escape",
				defaultPrevented: false,
				anyOpen: true,
				ownsTarget: true,
			})
		).toBe("close-consume");
	});

	it("a pop open in pane A, Escape in pane B: closes, never consumes", () => {
		expect(
			stripEscapeVerdict({
				key: "Escape",
				defaultPrevented: false,
				anyOpen: true,
				ownsTarget: false,
			})
		).toBe("close");
	});
});
