import { describe, expect, it } from "vitest";
import { StrokeFrame } from "./StrokeFrame";

describe("StrokeFrame — the stroke frame lock lifecycle", () => {
	it("normal gesture: unlocked → begin locks → end releases", () => {
		const f = new StrokeFrame();
		expect(f.locked).toBe(false);
		f.begin();
		expect(f.locked).toBe(true);
		f.end();
		expect(f.locked).toBe(false);
	});

	it("THE LEAK: cancel mid-stroke releases the lock for the next note", () => {
		const f = new StrokeFrame();
		f.begin();
		f.cancel();
		expect(f.locked).toBe(false);
	});

	it("cancel and end are idempotent and safe in any state", () => {
		const f = new StrokeFrame();
		f.cancel();
		f.end();
		expect(f.locked).toBe(false);
		f.begin();
		f.cancel();
		f.cancel();
		expect(f.locked).toBe(false);
		f.begin();
		expect(f.locked).toBe(true);
	});
});
