import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parsePage, serializePage } from "./PageData";

const PAGE_ID = "createdat-nondeterminism";
const T1 = 1_000_000_000_000;
const T2 = 2_000_000_000_000;

function sidecarWithout(): string {
	return JSON.stringify({
		schemaVersion: 1,
		pageId: PAGE_ID,
		surface: "inline",
		textBoxes: [],
		images: [],
		strokes: [
			{ id: "s1", tool: "pen", color: "#4b7bec", width: 2, pts: [10, 20, 0.5, 0, 30, 40, 0.5, 8] },
		],
	});
}

function sidecarWith(createdAt: number): string {
	const raw = JSON.parse(sidecarWithout()) as { strokes: Record<string, unknown>[] };
	raw.strokes[0]!.createdAt = createdAt;
	return JSON.stringify(raw);
}

function parseAt(now: number, text: string) {
	vi.setSystemTime(now);
	return parsePage(text, PAGE_ID);
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
	vi.useRealTimers();
});

describe("a stroke with no createdAt reads the fixed fallback, not the time of the load", () => {
	it("the harness holds: the clock is frozen, one stroke loads, and a REAL createdAt is kept exactly", () => {
		const kept = parseAt(T1, sidecarWith(12345));
		expect(kept.data.strokes).toHaveLength(1);
		expect(kept.data.strokes[0]!.createdAt).toBe(12345);
		expect(kept.damaged).toBeFalsy();

		expect(parseAt(T1, sidecarWithout()).data.strokes[0]!.createdAt).toBe(0);
		expect(parseAt(T2, sidecarWithout()).data.strokes[0]!.createdAt).toBe(0);
	});

	it("is deterministic: identical bytes, two loads at two clocks, one model", () => {
		const bytes = sidecarWithout();
		const first = parseAt(T1, bytes).data.strokes[0]!.createdAt;
		const second = parseAt(T2, bytes).data.strokes[0]!.createdAt;

		expect(first).toBe(0);
		expect(second).toBe(0);
		expect(parseAt(T1, bytes).damaged).toBeFalsy();
	});

	it("re-serialising the same file twice gives the same bytes, each with createdAt 0", () => {
		const bytes = sidecarWithout();
		const outA = serializePage(parseAt(T1, bytes).data);
		const outB = serializePage(parseAt(T2, bytes).data);
		expect(outA).toBe(outB);
		expect(outA).toContain('"createdAt":0');
	});

	it("the same bytes parse to the same model however far apart the loads are", () => {
		const bytes = sidecarWithout();
		expect(parseAt(T2, bytes).data.strokes[0]!.createdAt).toBe(
			parseAt(T1, bytes).data.strokes[0]!.createdAt
		);
	});

	it("loading and re-saving one file twice produces identical bytes", () => {
		const bytes = sidecarWithout();
		expect(serializePage(parseAt(T2, bytes).data)).toBe(serializePage(parseAt(T1, bytes).data));
	});
});
