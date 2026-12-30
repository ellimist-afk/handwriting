import { describe, expect, it } from "vitest";
import css from "../../styles.css?raw";
import { codeOnly } from "../CodeOnly";
import { popFlipFor, popRightOffset } from "./PopPlacement";
import { TOOLBAR_CORNERS, toolbarCornerClass } from "./ToolbarCorner";

describe("popFlipFor: which way a pop opens", () => {
	it("opens downward from every top anchor", () => {
		expect(popFlipFor("top-left")).toBe("down");
		expect(popFlipFor("top-right")).toBe("down");
		expect(popFlipFor("top-center")).toBe("down");
	});

	it("opens downward from every middle-row anchor", () => {
		expect(popFlipFor("middle-left")).toBe("down");
		expect(popFlipFor("middle-center")).toBe("down");
		expect(popFlipFor("middle-right")).toBe("down");
	});

	it("opens upward from every bottom anchor, the centre column included", () => {
		expect(popFlipFor("bottom-left")).toBe("up");
		expect(popFlipFor("bottom-right")).toBe("up");
		expect(popFlipFor("bottom-center")).toBe("up");
	});

	it("answers for every anchor the plugin offers", () => {
		for (const corner of TOOLBAR_CORNERS) {
			expect(["up", "down"]).toContain(popFlipFor(corner));
		}
	});
});

describe("styles.css carries a flip rule for exactly the upward anchors", () => {
	const cssCode = codeOnly(css);

	for (const corner of TOOLBAR_CORNERS) {
		const cls = toolbarCornerClass(corner);
		const wantsFlip = popFlipFor(corner) === "up";

		it(`${corner}: ${wantsFlip ? "has" : "has no"} pop and tooltip flip rules`, () => {
			for (const child of [".handwriting-slider-pop", ".handwriting-strip-tip"]) {
				const selector = `.handwriting-mobile-tools.${cls} ${child}`;
				expect(
					cssCode.includes(selector),
					wantsFlip
						? `${selector} is missing: this anchor's pops would open off the glass`
						: `${selector} should not exist: this anchor has room to open downward`
				).toBe(wantsFlip);
			}
		});
	}
});

describe("popRightOffset: centred under its button, kept inside the pane", () => {
	const pane = { left: 0, right: 1000 };
	const strip = { left: 400, right: 600 };

	it("centres the pop under its button when there is room", () => {
		const button = { left: 500, right: 540 };
		expect(popRightOffset({ strip, button, popWidth: 120, pane })).toBe(20);
	});

	it("stops the pop's left edge at the pane's left edge", () => {
		const narrowPane = { left: 380, right: 1000 };
		const button = { left: 405, right: 445 };
		const right = popRightOffset({ strip, button, popWidth: 200, pane: narrowPane });
		expect(strip.right - right - 200).toBe(380);
	});

	it("stops the pop's right edge at the pane's right edge", () => {
		const tightPane = { left: 0, right: 610 };
		const button = { left: 555, right: 595 };
		const right = popRightOffset({ strip, button, popWidth: 120, pane: tightPane });
		expect(strip.right - right).toBe(610);
	});

	it("agrees with the old strip-edge clamp when the strip sits in a corner", () => {
		const cornerStrip = { left: 800, right: 992 };
		const cornerPane = { left: 0, right: 1000 };
		const button = { left: 950, right: 990 };
		const right = popRightOffset({
			strip: cornerStrip,
			button,
			popWidth: 120,
			pane: cornerPane,
		});
		expect(cornerStrip.right - right).toBeLessThanOrEqual(cornerPane.right);
		expect(right).toBeGreaterThan(-10);
	});

	it("keeps the left edge when the pop is wider than the pane", () => {
		const tiny = { left: 500, right: 560 };
		const right = popRightOffset({
			strip,
			button: { left: 500, right: 540 },
			popWidth: 300,
			pane: tiny,
		});
		expect(strip.right - right - 300).toBe(500);
	});
});
