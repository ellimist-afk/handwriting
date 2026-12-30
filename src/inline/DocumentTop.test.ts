import { describe, expect, it } from "vitest";

import { anchorTop, declaredPaddingTop } from "./DocumentTop";

function view(o: { contentTop: number; documentTop: number; scaleY?: number }) {
	const reads = { rect: 0, documentTop: 0 };
	return {
		reads,
		view: {
			contentDOM: {
				getBoundingClientRect: () => {
					reads.rect++;
					return { top: o.contentTop };
				},
			},
			get documentTop(): number {
				reads.documentTop++;
				return o.documentTop;
			},
			scaleY: o.scaleY ?? 1,
		},
	};
}

describe("declaredPaddingTop", () => {
	it("evaluates CodeMirror's own expression against the computed style", () => {
		expect(declaredPaddingTop("8px", 1)).toBe(8);
		expect(declaredPaddingTop("0px", 1)).toBe(0);
		expect(declaredPaddingTop("8.5px", 1)).toBe(8);
		expect(declaredPaddingTop("8px", 2)).toBe(16);
	});

	it("says nothing rather than zero when it cannot read the padding", () => {
		expect(declaredPaddingTop(undefined, 1)).toBeNull();
		expect(declaredPaddingTop("", 1)).toBeNull();
		expect(declaredPaddingTop("auto", 1)).toBeNull();
	});

	it("falls back to an unscaled reading rather than a nonsensical one", () => {
		expect(declaredPaddingTop("8px", 0)).toBe(8);
		expect(declaredPaddingTop("8px", Number.NaN)).toBe(8);
	});
});

describe("anchorTop", () => {
	it("adds the declared padding to the live content rect, and reads that rect once", () => {
		const { view: v, reads } = view({ contentTop: 40, documentTop: 40 });
		expect(anchorTop(v, "8px")).toBe(48);
		expect(reads.rect).toBe(1);
		expect(reads.documentTop).toBe(0);
	});

	it("is exactly CodeMirror's own answer once the belief is true", () => {
		const { view: v } = view({ contentTop: 40, documentTop: 48 });
		expect(anchorTop(v, "8px")).toBe(v.documentTop);
	});

	it("keeps CodeMirror's answer when the padding cannot be read, and reads no rect", () => {
		const { view: v, reads } = view({ contentTop: 40, documentTop: 48 });
		expect(anchorTop(v, undefined)).toBe(48);
		expect(reads.documentTop).toBe(1);
		expect(reads.rect).toBe(0);
	});

	it("passes the rect term through untouched, which is the case that must not move", () => {
		const before = anchorTop(view({ contentTop: 40, documentTop: 48 }).view, "8px");
		const after = anchorTop(view({ contentTop: 136, documentTop: 144 }).view, "8px");
		expect(after - before).toBe(96);
	});
});

it("uses live uniform zoom before CM measures, retaining the settled Y/X ratio", () => {
 const v = { contentDOM: { getBoundingClientRect: () => ({ top: 20 }) }, documentTop: 28, scaleX: 1, scaleY: 1 };
 expect(anchorTop(v, "8px", 1.75)).toBe(34);
 const settled = { ...v, scaleX: 1.75, scaleY: 1.7518 };
 expect(anchorTop(settled, "8px", 1.75)).toBe(anchorTop(settled, "8px"));
 expect(anchorTop(settled, "8px", 1)).toBeCloseTo(20 + 8 * settled.scaleY / settled.scaleX);
 expect(anchorTop(v, undefined, 1.75)).toBe(28);
});
