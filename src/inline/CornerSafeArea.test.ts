import { describe, expect, it } from "vitest";
import css from "../../styles.css?raw";
import {
	TOOLBAR_CORNERS,
	isCenterColumnAnchor,
	toolbarAnchorColumn,
	toolbarAnchorRow,
	toolbarCornerClass,
} from "./ToolbarCorner";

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
		[...body.matchAll(new RegExp(`(?:^|;)\\s*${property}\\s*:([^;]*)`, "g"))].map((m) =>
			m[1]!.trim()
		)
	);
}

describe("styles.css - toolbar anchors clear every unsafe edge they touch", () => {
	for (const corner of TOOLBAR_CORNERS) {
		const cls = toolbarCornerClass(corner);
		const row = toolbarAnchorRow(corner);
		const column = toolbarAnchorColumn(corner);
		const vertical = row === "middle" ? (["top", "bottom"] as const) : ([row] as const);
		const horizontal = column === "center" ? [] : ([column] as const);
		const axes = [...vertical, ...horizontal];

		it.each(axes)(`${corner}: every rule that sets %s adds the safe-area inset`, (axis) => {
			const selectors = [
				`.handwriting-mobile-tools.${cls}`,
				`.handwriting-pen-pill.${cls}`,
			];
			if (row !== "middle" || axis === "left" || axis === "right") {
				selectors.push(`.is-mobile .handwriting-pen-pill.${cls}`);
			}

			for (const selector of selectors) {
				const values = valuesFor(selector, axis);
				expect(values.length, `${selector} sets no ${axis}`).toBeGreaterThan(0);
				for (const value of values) {
					expect(
						value,
						`${selector} sets ${axis} from the raw screen edge, not the safe area`
					).toMatch(new RegExp(`env\\(\\s*safe-area-inset-${axis}\\s*,\\s*0px\\s*\\)`));
				}
			}
		});
	}

	it("the centre column uses inline auto margins, not a transform", () => {
		for (const corner of TOOLBAR_CORNERS.filter((c) => isCenterColumnAnchor(c))) {
			const cls = toolbarCornerClass(corner);
			for (const selector of [
				`.handwriting-mobile-tools.${cls}`,
				`.handwriting-pen-pill.${cls}`,
			]) {
				const bodies = declarationsFor(selector);
				expect(bodies.length, `rule missing: ${selector}`).toBeGreaterThan(0);
				const body = bodies.join(";");
				expect(body, `${selector} does not pin both horizontal insets`).toMatch(
					/(?:^|;)\s*left\s*:\s*0/
				);
				expect(body, `${selector} does not pin both horizontal insets`).toMatch(
					/(?:^|;)\s*right\s*:\s*0/
				);
				expect(body, `${selector} does not centre with auto margins`).toMatch(
					/margin-left\s*:\s*auto/
				);
				expect(body, `${selector} does not centre with auto margins`).toMatch(
					/margin-right\s*:\s*auto/
				);
				expect(
					body,
					`${selector} centres with a transform, which applyHeaderClearance overwrites`
				).not.toMatch(/transform\s*:/);
			}
		}
	});

	it("the middle row centres vertically between safe bounds without a transform", () => {
		for (const corner of ["middle-left", "middle-center", "middle-right"] as const) {
			const cls = toolbarCornerClass(corner);
			for (const selector of [
				`.handwriting-mobile-tools.${cls}`,
				`.handwriting-pen-pill.${cls}`,
			]) {
				const body = declarationsFor(selector).join(";");
				expect(valuesFor(selector, "top")).toContain(
					"calc(env(safe-area-inset-top, 0px) + 8px)"
				);
				expect(valuesFor(selector, "bottom")).toContain(
					"calc(env(safe-area-inset-bottom, 0px) + 8px)"
				);
				expect(body, `${selector} has no auto top margin`).toMatch(
					/(?:^|;)\s*margin-top\s*:\s*auto/
				);
				expect(body, `${selector} has no auto bottom margin`).toMatch(
					/(?:^|;)\s*margin-bottom\s*:\s*auto/
				);
				expect(body, `${selector} centres with a transform`).not.toMatch(/transform\s*:/);
			}
			const strip = declarationsFor(`.handwriting-mobile-tools.${cls}`).join(";");
			expect(strip, `${corner} strip can stretch between its bounds`).toMatch(
				/(?:^|;)\s*height\s*:\s*fit-content/
			);
		}
	});

	it("the middle row's sides keep safe-area and concentric pill offsets", () => {
		for (const [corner, side] of [
			["middle-left", "left"],
			["middle-right", "right"],
		] as const) {
			const cls = toolbarCornerClass(corner);
			expect(valuesFor(`.handwriting-mobile-tools.${cls}`, side)).toContain(
				`calc(env(safe-area-inset-${side}, 0px) + 8px)`
			);
			expect(valuesFor(`.handwriting-pen-pill.${cls}`, side)).toContain(
				`calc(env(safe-area-inset-${side}, 0px) + 11px)`
			);
			expect(valuesFor(`.is-mobile .handwriting-pen-pill.${cls}`, side)).toEqual([
				`calc(env(safe-area-inset-${side}, 0px) + 15px)`,
			]);
		}
	});

	it("the pill is still a circle at the middles, and the strip still shrink-wraps", () => {
		for (const corner of TOOLBAR_CORNERS.filter((c) => isCenterColumnAnchor(c))) {
			const cls = toolbarCornerClass(corner);

			const widths = declarationsFor(`.handwriting-pen-pill.${cls}`)
				.join(";")
				.match(/(?:^|;)\s*width\s*:\s*([^;]+)/g);
			expect(widths, `.handwriting-pen-pill.${cls} declares no width at all`).not.toBeNull();
			expect(
				widths![widths!.length - 1],
				`.handwriting-pen-pill.${cls} ends up shrink-wrapped, so its circle is an ellipse`
			).toMatch(/34px/);

			const strip = declarationsFor(`.handwriting-mobile-tools.${cls}`).join(";");
			expect(
				strip,
				`.handwriting-mobile-tools.${cls} must shrink-wrap or the auto margins centre nothing`
			).toMatch(/width\s*:\s*fit-content/);
		}
	});

	it("the inset is unconditional, not gated behind a platform class", () => {
		for (const corner of TOOLBAR_CORNERS) {
			const cls = toolbarCornerClass(corner);
			const bodies = declarationsFor(`.handwriting-mobile-tools.${cls}`);
			expect(bodies.length, `base strip rule missing for ${corner}`).toBeGreaterThan(0);
		}
		expect(bare).not.toMatch(/\.handwriting-ios\s+\.handwriting-(mobile-tools|pen-pill)/);
	});

	it("android keeps its notification-shade constants, and only on android", () => {
		for (const [selector, expected] of [
			[".handwriting-android .handwriting-mobile-tools.handwriting-corner-top-center", 48],
			[".handwriting-android .handwriting-mobile-tools.handwriting-corner-top-right", 48],
			[".handwriting-android .handwriting-mobile-tools.handwriting-corner-top-left", 48],
			[".handwriting-android .handwriting-pen-pill.handwriting-corner-top-center", 55],
			[".handwriting-android .handwriting-pen-pill.handwriting-corner-top-right", 55],
			[".handwriting-android .handwriting-pen-pill.handwriting-corner-top-left", 55],
			[".handwriting-android .handwriting-mobile-tools.handwriting-corner-left-edge", 48],
			[".handwriting-android .handwriting-mobile-tools.handwriting-corner-right-edge", 48],
			[".handwriting-android .handwriting-pen-pill.handwriting-corner-left-edge", 48],
			[".handwriting-android .handwriting-pen-pill.handwriting-corner-right-edge", 48],
		] as Array<[string, number]>) {
			const values = valuesFor(selector, "top");
			expect(values.length, `android rule missing: ${selector}`).toBeGreaterThan(0);
			expect(values[values.length - 1], `${selector} ends on the wrong shade offset`).toMatch(
				new RegExp(`calc\\(\\s*env\\(\\s*safe-area-inset-top\\s*,\\s*0px\\s*\\)\\s*\\+\\s*${expected}px\\s*\\)`)
			);
		}

		for (const corner of ["middle-left", "middle-center", "middle-right"] as const) {
			for (const kind of ["handwriting-mobile-tools", "handwriting-pen-pill"] as const) {
				const selector = `.handwriting-android .${kind}.${toolbarCornerClass(corner)}`;
				expect(declarationsFor(selector), `${selector} must not inherit the top-row shade`).toEqual([]);
			}
		}

		for (const block of bare.match(/[^{}]+\{[^{}]*\}/g) ?? []) {
			const brace = block.indexOf("{");
			const selector = block.slice(0, brace);
			const body = block.slice(brace + 1, -1);
			if (!/top:\s*calc\([^;]*\+\s*(48|55)px/.test(body)) continue;
			expect(selector, `shade constant outside android: ${selector.trim()}`).toMatch(
				/\.handwriting-android\b/
			);
		}
	});
});

describe("styles.css - the recording dot wears an accent a theme keeps", () => {
	const body = (): string => {
		const at = css.indexOf("\n.handwriting-recording-dot {");
		expect(at, "the recording dot has no rule in styles.css any more").toBeGreaterThan(-1);
		const end = css.indexOf("}", at);
		expect(end, "the recording dot's rule has no end").toBeGreaterThan(at);
		return css.slice(at, end);
	};

	it("takes its colour from the accent themes actually keep", () => {
		expect(body(), "the dot no longer asks for the interactive accent").toMatch(
			/color\s*:\s*var\(--interactive-accent\)/
		);
	});

	it("never hardcodes a colour, so a deliberate theme accent still wins", () => {
		expect(
			body(),
			"the dot hardcodes a colour, which overrides whatever accent the theme chose"
		).not.toMatch(/color\s*:\s*(#|rgb|hsl)/);
	});
});

describe("styles.css - the slider pop declares its own width", () => {
	const POP = ".handwriting-slider-pop";
	function widthsIn(body: string): string[] {
		return [...body.matchAll(/(?:^|;)\s*width\s*:([^;]*)/g)].map((m) => m[1]!.trim());
	}

	it("gives the pop a width rather than letting its contents pick one", () => {
		expect(declarationsFor(POP).length, `${POP} rule missing`).toBeGreaterThan(0);
		const widths = declarationsFor(POP).flatMap(widthsIn);
		expect(
			widths.length,
			"the pop takes its widest child's width, so the preset row moves it"
		).toBeGreaterThan(0);
		for (const w of widths) {
			expect(w, `${POP} width is content-driven: ${w}`).toMatch(/^\d+(\.\d+)?px$/);
		}
	});

	it("states the box model that width is measured in", () => {
		const boxes = declarationsFor(POP).flatMap((body) =>
			[...body.matchAll(/(?:^|;)\s*box-sizing\s*:([^;]*)/g)].map((m) => m[1]!.trim())
		);
		expect(boxes, `${POP} inherits its box model`).toContain("border-box");
	});

	it("nothing anywhere in the stylesheet takes the width away again", () => {
		for (const block of bare.match(/[^{}]+\{[^{}]*\}/g) ?? []) {
			const brace = block.indexOf("{");
			const selector = block.slice(0, brace);
			if (!selector.includes(POP)) continue;
			for (const w of widthsIn(block.slice(brace + 1, -1))) {
				expect(w, `${POP} width undone by ${selector.trim()}`).not.toMatch(
					/^(auto|max-content|min-content|fit-content)/
				);
			}
		}
	});
});
