import { describe, expect, it } from "vitest";
import { StrokeMetrics } from "./StrokeMetrics";

describe("StrokeMetrics prediction reporting", () => {
	it("does not leak predMode from one stroke into the next", () => {
		const m = new StrokeMetrics();
		m.begin("ink", 0);
		m.setPrediction("on", "extrap");
		expect(m.end(10).predMode).toBe("on");

		m.begin("ink", 20);
		const second = m.end(30);
		expect(second.predMode).toBe("off");
		expect(second.predApi).toBe("unknown");
	});

	it("reports on for a stroke that really did predict", () => {
		const m = new StrokeMetrics();
		m.begin("ink", 0);
		m.setPrediction("on", "chromium");
		const s = m.end(10);
		expect(s.predMode).toBe("on");
		expect(s.predApi).toBe("chromium");
	});

	it("tail counters reset per stroke, so zero means this stroke", () => {
		const m = new StrokeMetrics();
		m.begin("ink", 0);
		m.setPrediction("on", "extrap");
		m.recordTail(4, 12, 3);
		expect(m.end(10).predTails).toBe(1);

		m.begin("ink", 20);
		expect(m.end(30).predTails).toBe(0);
	});
});
