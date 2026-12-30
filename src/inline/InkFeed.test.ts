import { describe, expect, it } from "vitest";
import { InkFeedArbiter } from "./InkFeed";

describe("InkFeedArbiter", () => {
	it("feeds every raw sample on a raw-only stream (Chromium)", () => {
		const a = new InkFeedArbiter();
		a.strokeStart(100);
		a.noteRawChannel();
		expect(a.feed([104, 108, 112])).toEqual([0, 1, 2]);
		expect(a.feed([116, 120])).toEqual([0, 1]);
		expect(a.moveFeedsInk()).toBe(false);
	});

	it("feeds every move sample when raw never arrives (WebKit)", () => {
		const a = new InkFeedArbiter();
		a.strokeStart(100);
		expect(a.moveFeedsInk()).toBe(true);
		expect(a.feed([104, 106, 108, 110])).toEqual([0, 1, 2, 3]);
		expect(a.feed([112, 114])).toEqual([0, 1]);
		expect(a.moveFeedsInk()).toBe(true);
	});

	it("a raw before the stroke does not silence its move feed: the latch is per stroke", () => {
		const a = new InkFeedArbiter();
		a.noteRawChannel();
		a.strokeStart(100);
		expect(a.moveFeedsInk()).toBe(true);
	});

	it("a move flushed ahead of the first raw feeds once, raw duplicates drop", () => {
		const a = new InkFeedArbiter();
		a.strokeStart(100);
		expect(a.moveFeedsInk()).toBe(true);
		expect(a.feed([104, 108, 112])).toEqual([0, 1, 2]);
		a.noteRawChannel();
		expect(a.feed([104, 108, 112, 116])).toEqual([3]);
		expect(a.moveFeedsInk()).toBe(false);
	});

	it("hover-tail samples stamped before the down never ink", () => {
		const a = new InkFeedArbiter();
		a.strokeStart(100);
		expect(a.feed([92, 96, 100, 104, 108])).toEqual([3, 4]);
	});

	it("the stroke boundary resets the high-water mark", () => {
		const a = new InkFeedArbiter();
		a.strokeStart(100);
		expect(a.feed([104, 108])).toEqual([0, 1]);
		a.strokeEnd();
		expect(a.feed([200, 204])).toEqual([]);
		a.strokeStart(300);
		expect(a.feed([304, 308])).toEqual([0, 1]);
	});

	it("overlap between consecutive move lists drops by timestamp", () => {
		const a = new InkFeedArbiter();
		a.strokeStart(100);
		expect(a.feed([104, 108])).toEqual([0, 1]);
		expect(a.feed([108, 112, 116])).toEqual([1, 2]);
	});

	it("quantized equal stamps inside one list all ink", () => {
		const a = new InkFeedArbiter();
		a.strokeStart(100);
		expect(a.feed([104, 104, 108])).toEqual([0, 1, 2]);
		expect(a.feed([108, 112])).toEqual([1]);
	});
});
