import { afterEach, describe, expect, it, vi } from "vitest";
import { contentOrigin, contentOriginLeft, letterWidth } from "./ContentOrigin";

type Fields = Record<string, unknown>;

interface Rect {
	left: number;
	width: number;
	height: number;
}

function fakeKid(tag: string, classes: string[] = []): Fields {
	const kid: Fields = {
		tagName: tag,
		classList: {
			length: classes.length,
			contains: (c: string) => classes.includes(c),
		},
	};
	classes.forEach((c, i) => {
		(kid.classList as Record<string, unknown>)[String(i)] = c;
	});
	return kid;
}

const TABLE_KIDS = (): Fields[] => [fakeKid("DIV", ["cm-table-widget"])];

function fakeChild(rect: Rect, isLine: boolean, widget = false, kids?: Fields[]): Fields {
	return {
		getBoundingClientRect: () => rect,
		classList: { contains: (c: string) => c === "cm-line" && isLine },
		children: kids ?? (widget ? TABLE_KIDS() : []),
		querySelector: () => {
			throw new Error("the block-widget probe must not walk the subtree");
		},
	};
}

function fakeContent(children: Fields[], ownLeft: number): HTMLElement {
	return {
		children,
		getBoundingClientRect: () => ({ left: ownLeft, width: 0, height: 0 }),
	} as unknown as HTMLElement;
}

const R = (left: number, width = 100, height = 20): Rect => ({ left, width, height });

describe("contentOriginLeft: candidate selection", () => {
	it("prefers .cm-line children over other children, even when others is larger", () => {
		const content = fakeContent(
			[
				fakeChild(R(9999), false),
				fakeChild(R(380), true),
			],
			0
		);
		expect(contentOriginLeft(content)).toBe(380);
	});

	it("returns the MAXIMUM among line candidates, not the first or last scanned", () => {
		const content = fakeContent(
			[fakeChild(R(200), true), fakeChild(R(380), true), fakeChild(R(300), true)],
			0
		);
		expect(contentOriginLeft(content)).toBe(380);
	});

	it("skips a degenerate rect (zero width) even if it reports the largest left", () => {
		const content = fakeContent(
			[fakeChild(R(9999, 0, 20), true), fakeChild(R(380), true)],
			0
		);
		expect(contentOriginLeft(content)).toBe(380);
	});

	it("KEEPS a flat rect (zero height, real width) - 1.4.10 dropped that arm", () => {
		const flat = fakeChild(R(380, 100, 0), true);
		expect(contentOriginLeft(fakeContent([flat], 0))).toBe(380);
		const flatBlock = fakeChild(R(380, 100, 0), false);
		expect(contentOriginLeft(fakeContent([flatBlock], 0))).toBe(380);
	});

	it("falls back to the `others` pool only when no usable .cm-line exists", () => {
		const content = fakeContent(
			[fakeChild(R(9999, 0, 0), true), fakeChild(R(220), false)],
			0
		);
		expect(contentOriginLeft(content)).toBe(220);
	});

	it("reports COLUMN NOT FOUND when nothing usable is found at all", () => {
		const content = fakeContent(
			[fakeChild(R(1, 0, 0), true), fakeChild(R(2, 0, 0), false)],
			55
		);
		expect(contentOriginLeft(content)).toBeNull();
	});

	it("reports COLUMN NOT FOUND for an empty document", () => {
		expect(contentOriginLeft(fakeContent([], 42))).toBeNull();
	});

	it("finds a line past the twelfth child, which the old window could not", () => {
		const children: Fields[] = [];
		for (let i = 0; i < 12; i++) children.push(fakeChild(R(1, 0, 0), false));
		children.push(fakeChild(R(9999), true));
		const content = fakeContent(children, 7);
		expect(contentOriginLeft(content)).toBe(9999);
	});

	it("does see a candidate within the 12-child scan window", () => {
		const children: Fields[] = [];
		for (let i = 0; i < 11; i++) children.push(fakeChild(R(1, 0, 0), false));
		children.push(fakeChild(R(9999), true));
		const content = fakeContent(children, 7);
		expect(contentOriginLeft(content)).toBe(9999);
	});
});

describe("contentOrigin: the two-phase scan", () => {
	it("phase A wins over phase B even when a non-line child reports a larger left", () => {
		const line = fakeChild(R(380), true);
		const content = fakeContent([fakeChild(R(960), false), line], 0);
		expect(contentOrigin(content).line).toBe(line);
		expect(contentOriginLeft(content)).toBe(380);
	});

	it("phase B runs only when phase A found no usable line", () => {
		const block = fakeChild(R(220), false);
		const content = fakeContent([fakeChild(R(9999, 0, 0), true), block], 0);
		expect(contentOrigin(content).line).toBe(block);
	});

	it("drops a line carrying a block widget before reading its rect", () => {
		const text = fakeChild(R(380), true);
		const tableLine = fakeChild(R(451.5), true, true);
		expect(contentOriginLeft(fakeContent([tableLine, text], 0))).toBe(380);
	});

	it("falls through to phase B when every sampled line carries a widget", () => {
		const children: Fields[] = [];
		for (let i = 0; i < 14; i++) children.push(fakeChild(R(300), true, true));
		expect(contentOriginLeft(fakeContent(children, 0))).toBe(300);
	});

	it("spends the rect budget on both ends of the line list, not the head", () => {
		const children: Fields[] = [];
		for (let i = 0; i < 12; i++) children.push(fakeChild(R(364), true));
		children.push(fakeChild(R(380), true));
		expect(contentOriginLeft(fakeContent(children, 0))).toBe(380);
	});

	it("still reads no more than 12 rects, so the middle of a long note is unread", () => {
		const children: Fields[] = [];
		for (let i = 0; i < 400; i++) children.push(fakeChild(R(380), true));
		children[200] = fakeChild(R(9999), true);
		expect(contentOriginLeft(fakeContent(children, 0))).toBe(380);
	});
});

describe("contentOrigin: the element the left edge was read from", () => {
	it("returns the element that won, not merely one that was scanned", () => {
		const winner = fakeChild(R(380), true);
		const content = fakeContent([fakeChild(R(200), true), winner, fakeChild(R(300), true)], 0);
		const origin = contentOrigin(content);
		expect(origin.left).toBe(380);
		expect(origin.line).toBe(winner);
	});

	it("agrees with contentOriginLeft, which is a wrapper over it", () => {
		const content = fakeContent([fakeChild(R(9999), false), fakeChild(R(380), true)], 0);
		expect(contentOrigin(content).left).toBe(contentOriginLeft(content));
	});

	it("never returns a degenerate child, the way the left edge never uses one", () => {
		const real = fakeChild(R(380), true);
		const content = fakeContent([fakeChild(R(9999, 0, 0), true), real], 0);
		expect(contentOrigin(content).line).toBe(real);
	});

	it("reports no element and no left edge for COLUMN NOT FOUND", () => {
		const origin = contentOrigin(fakeContent([], 42));
		expect(origin.left).toBeNull();
		expect(origin.line).toBeNull();
	});

	it("returns a line from the `others` pool when no .cm-line is usable", () => {
		const other = fakeChild(R(300), false);
		const content = fakeContent([fakeChild(R(200), false), other], 0);
		expect(contentOrigin(content).line).toBe(other);
	});
});

describe("contentOrigin: what one call costs", () => {
	function countingLine(rect: Rect, seen: { n: number }, kids: Fields[] = []): Fields {
		return {
			getBoundingClientRect: () => rect,
			classList: {
				contains: (c: string) => {
					seen.n++;
					return c === "cm-line";
				},
			},
			children: kids,
			querySelector: () => {
				throw new Error("the block-widget probe must not walk the subtree");
			},
		};
	}

	it("visits the ends of the child list, not all of it", () => {
		const seen = { n: 0 };
		const children: Fields[] = [];
		for (let i = 0; i < 400; i++) children.push(countingLine(R(380), seen));
		expect(contentOriginLeft(fakeContent(children, 0))).toBe(380);
		expect(seen.n).toBeLessThanOrEqual(2 * 6 + 4);
		expect(seen.n).toBeGreaterThanOrEqual(2 * 6);
	});

	it("probes the widget shapes without descending into the line", () => {
		const seen = { n: 0 };
		const table = countingLine(R(451.5), seen, [fakeKid("DIV", ["cm-table-widget"])]);
		const text = countingLine(R(380), seen);
		expect(contentOriginLeft(fakeContent([table, text], 0))).toBe(380);
	});

	it("allocates no index array, so a 400-line viewport allocates nothing", () => {
		const seen = { n: 0 };
		const children: Fields[] = [];
		for (let i = 0; i < 400; i++) children.push(countingLine(R(380), seen));
		children[0] = countingLine(R(300), seen);
		children[399] = countingLine(R(420), seen);
		expect(contentOriginLeft(fakeContent(children, 0))).toBe(420);
	});
});

describe("contentOrigin: inline embeds inside an ordinary line", () => {
	it("keeps a line whose image embed is an inline span", () => {
		const inline = fakeChild(R(380), true, false, [
			fakeKid("SPAN", ["internal-embed", "image-embed", "is-loaded"]),
		]);
		const table = fakeChild(R(451.5), true, true);
		expect(contentOriginLeft(fakeContent([inline, table], 0))).toBe(380);
	});

	it("still rejects a line whose image embed is a block div", () => {
		const block = fakeChild(R(9999), true, false, [
			fakeKid("DIV", ["internal-embed", "media-embed", "image-embed"]),
		]);
		const text = fakeChild(R(380), true);
		expect(contentOriginLeft(fakeContent([block, text], 0))).toBe(380);
	});

	it("does not let inline images starve phase A into the wide-block defect", () => {
		const children: Fields[] = [];
		for (let i = 0; i < 12; i++) {
			children.push(
				fakeChild(R(380), true, false, [fakeKid("SPAN", ["image-embed"])])
			);
		}
		children.push(fakeChild(R(451.5), true, true));
		expect(contentOriginLeft(fakeContent(children, 0))).toBe(380);
	});

	it("finds a fenced block by its class prefix without a substring selector", () => {
		const dv = fakeChild(R(9999), true, false, [
			fakeKid("DIV", ["block-language-dataview"]),
		]);
		const text = fakeChild(R(380), true);
		expect(contentOriginLeft(fakeContent([dv, text], 0))).toBe(380);
	});
});

describe("contentOrigin: the rect budget", () => {
	function starved(): Fields[] {
		const children: Fields[] = [];
		for (let i = 0; i < 6; i++) children.push(fakeChild(R(1, 0, 20), true));
		children.push(fakeChild(R(380), false));
		for (let i = 0; i < 7; i++) children.push(fakeChild(R(2, 0, 20), true));
		return children;
	}

	it("is not exhausted by zero-width sampled lines", () => {
		expect(contentOriginLeft(fakeContent(starved(), 55))).toBe(380);
	});

	it("still reports COLUMN NOT FOUND when nothing has a width", () => {
		const children: Fields[] = [];
		for (let i = 0; i < 14; i++) children.push(fakeChild(R(1, 0, 20), true));
		expect(contentOriginLeft(fakeContent(children, 55))).toBeNull();
	});
});

describe("letterWidth", () => {
	afterEach(() => void vi.unstubAllGlobals());
	function fakePage(wide: Record<string, number>) {
		vi.stubGlobal("getComputedStyle", ({ family, wordSpacing }: { family: string; wordSpacing: string }) => ({ fontStyle: "normal", fontWeight: "400", fontFamily: family, letterSpacing: "normal", wordSpacing, fontSize: "17px" }));
		let canvases = 0;
		const page = { createElement: () => {
			canvases++;
			const pen = { font: "", measureText: (text: string) => {
				const [, size, family] = /(\d+)px (.*)$/.exec(pen.font)!;
				return { width: text.length * Number(size) * wide[family!]! };
			} };
			return { getContext: () => pen };
		} };
		return { letters: (family: string, wordSpacing = "normal") => letterWidth({ ownerDocument: page, family, wordSpacing } as unknown as Element), canvases: () => canvases };
	}

	it("a hundred measures make one canvas, each in its own font, and one more in another window", () => {
		const { letters, canvases } = fakePage({ Text: 0.5, Wide: 0.6 }), other = fakePage({ Wide: 0.7 });
		for (let i = 0; i < 50; i++) {
			expect(letters("Text")).toBeCloseTo(0.5, 9);
			expect(letters("Wide")).toBeCloseTo(0.6, 9);
		}
		expect(other.letters("Wide")).toBeCloseTo(0.7, 9);
		expect([canvases(), other.canvases()]).toEqual([1, 1]);
	});
	it("a font that is there only later counts from then on", () => {
		const wide = { Late: 0.5 }, { letters } = fakePage(wide);
		expect(letters("Late")).toBeCloseTo(0.5, 9);
		wide.Late = 0.6;
		expect(letters("Late")).toBeCloseTo(0.6, 9);
	});
	it("the same font with half a px more between its words on one side is another one, on both sides the same", () => {
		const { letters } = fakePage({ Text: 0.5 }), plain = letters("Text"), set = letters("Text", "0.5px");
		expect(set / plain - 1, "over the 0.003 that count as alike").toBeGreaterThan(0.006);
		expect(letters("Text", "0.5px")).toBe(set);
		expect(letters("Text", "0px")).toBe(plain);
	});
});
