import { describe, expect, it } from "vitest";
import css from "../../styles.css?raw";

const bare = css.replace(/\/\*[\s\S]*?\*\//g, " ");

function declarationsFor(selector: string): string[] {
	const out: string[] = [];
	for (const block of bare.match(/[^{}]+\{[^{}]*\}/g) ?? []) {
		const brace = block.indexOf("{");
		const selectors = block
			.slice(0, brace)
			.split(",")
			.map((s) => s.trim().replace(/\s+/g, " "));
		if (selectors.includes(selector)) out.push(block.slice(brace + 1, -1));
	}
	return out;
}

function valuesFor(selector: string, property: string): string[] {
	return declarationsFor(selector).flatMap((body) =>
		[...body.matchAll(new RegExp(`(?:^|;)\\s*${property}\\s*:([^;]*)`, "g"))].map((m) => m[1]!.trim())
	);
}

const SIDES = [
	["left-edge", "left", "right"],
	["right-edge", "right", "left"],
] as const;

describe("the column stands on its edge, centred top to bottom", () => {
	for (const [placement, side] of SIDES) {
		for (const el of ["handwriting-mobile-tools", "handwriting-pen-pill"]) {
			const sel = `.${el}.handwriting-corner-${placement}`;
			it(`${sel}: safe-area ${side}, middle-row top and bottom, auto block margins`, () => {
				expect(valuesFor(sel, side)).toContain(`calc(env(safe-area-inset-${side}, 0px) + 8px)`);
				expect(valuesFor(sel, "top")).toContain("calc(env(safe-area-inset-top, 0px) + 8px)");
				expect(valuesFor(sel, "bottom")).toContain("calc(env(safe-area-inset-bottom, 0px) + 8px)");
				expect(valuesFor(sel, "margin-top")).toContain("auto");
				expect(valuesFor(sel, "margin-bottom")).toContain("auto");
				expect(valuesFor(sel, "transform")).toEqual([]);
			});
		}
		it(`${placement}: the strip is as tall as its content`, () => {
			expect(valuesFor(`.handwriting-mobile-tools.handwriting-corner-${placement}`, "height")).toContain("fit-content");
		});
		it(`${placement}: the pill sits 11px in on desktop, 15px on mobile`, () => {
			expect(valuesFor(`.handwriting-pen-pill.handwriting-corner-${placement}`, side)).toContain(
				`calc(env(safe-area-inset-${side}, 0px) + 11px)`
			);
			expect(valuesFor(`.is-mobile .handwriting-pen-pill.handwriting-corner-${placement}`, side)).toContain(
				`calc(env(safe-area-inset-${side}, 0px) + 15px)`
			);
		});
	}
});

describe("the column's face stacks top to bottom", () => {
	it("is-column turns the face into a column that does not wrap", () => {
		const sel = ".handwriting-mobile-tools.is-column .handwriting-mobile-tools-face";
		expect(valuesFor(sel, "flex-direction")).toContain("column");
		expect(valuesFor(sel, "flex-wrap")).toContain("nowrap");
	});
});

describe("pops and the tip open sideways into the pane", () => {
	for (const [placement, side, away] of SIDES) {
		const strip = `.handwriting-mobile-tools.handwriting-corner-${placement}`;
		it(`${placement}: the slider pop opens on the ${away}, never under`, () => {
			const sel = `${strip} .handwriting-slider-pop`;
			expect(valuesFor(sel, side)).toContain("100%");
			expect(valuesFor(sel, "top")).not.toContain("100%");
			expect(valuesFor(sel, `margin-${side}`)).toContain("4px");
		});
		it(`${placement}: the tip opens on the ${away}`, () => {
			const sel = `${strip} .handwriting-strip-tip`;
			expect(valuesFor(sel, side)).toContain("100%");
			expect(valuesFor(sel, `margin-${side}`)).toContain("6px");
			expect(valuesFor(sel, away)).toContain("auto");
		});
		it(`${placement}: the folded group opens beside the column`, () => {
			const sel = `${strip} .handwriting-mobile-tools-more`;
			expect(valuesFor(sel, side)).toContain("100%");
			expect(valuesFor(sel, "width")).toContain("auto");
		});
	}
});

describe("two columns mirror: the first column is on the screen edge", () => {
	const face = (p: string) => `.handwriting-mobile-tools.handwriting-corner-${p}.is-wrapped .handwriting-mobile-tools-face`;

	it("a wrapped column fills down, then across, by rows", () => {
		const sel = ".handwriting-mobile-tools.is-column.is-wrapped .handwriting-mobile-tools-face";
		expect(valuesFor(sel, "grid-auto-flow")).toContain("column");
		expect(valuesFor(sel, "grid-template-rows")).toContain(
			"repeat(var(--hw-strip-rows, 2), var(--hw-strip-cell, 32px))"
		);
		expect(valuesFor(sel, "grid-template-columns")).toContain("repeat(var(--hw-column-cols, 2), var(--hw-strip-cell, 32px))");
	});

	it("the open More group on an edge is a grid no taller than the column's rows", () => {
		for (const edge of ["left-edge", "right-edge"]) {
			const sel = `.handwriting-mobile-tools.handwriting-corner-${edge}.is-more-open .handwriting-mobile-tools-more`;
			expect(valuesFor(sel, "display")).toContain("grid");
			expect(valuesFor(sel, "grid-auto-flow")).toContain("column");
			expect(valuesFor(sel, "grid-template-rows")).toContain("repeat(var(--hw-more-rows, 1), var(--hw-strip-cell, 32px))");
		}
	});

	it("the right edge's grid runs right to left; its children read left to right", () => {
		expect(valuesFor(face("right-edge"), "direction")).toContain("rtl");
		expect(valuesFor(`${face("right-edge")} > *`, "direction")).toContain("ltr");
	});

	it("the left edge's grid is not mirrored", () => {
		expect(valuesFor(face("left-edge"), "direction")).toEqual([]);
	});
});
