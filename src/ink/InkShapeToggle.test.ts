import { afterEach, describe, expect, it } from "vitest";
import {
	centerlineSmoothed,
	flattenStrokeShaped,
	inkShapingEnabled,
	setInkShaping,
} from "./InkShape";
import { flattenStroke, RibbonPt } from "./Ribbon";
import { PenStyle } from "./PenStyle";
import { InkStroke } from "./Stroke";

function screenRibbon(stroke: InkStroke): RibbonPt[] {
	const flat = stroke.tool === "highlighter";
	const style: PenStyle = {
		color: stroke.color,
		baseWidth: stroke.width,
		minWidthFactor: flat ? 0.9 : 0.35,
		gamma: flat ? 1 : 0.75,
		maxWidthFactor: 1,
		pressureOffWidthFactor: flat ? 0.95 : 0.7364923123758843,
	};
	return !flat && stroke.device !== "mouse" && inkShapingEnabled()
		? flattenStrokeShaped(stroke.points, style, 1)
		: flattenStroke(stroke.points, style, 1, centerlineSmoothed(flat));
}

function stroke(pts: Array<[number, number, number]>): InkStroke {
	const xs = pts.map((p) => p[0]);
	const ys = pts.map((p) => p[1]);
	return {
		id: "s1",
		tool: "pen",
		color: "#000000",
		width: 3,
		points: pts.map(([x, y, t]) => ({ x, y, pressure: 0.5, t })),
		bbox: {
			x: Math.min(...xs),
			y: Math.min(...ys),
			width: Math.max(...xs) - Math.min(...xs),
			height: Math.max(...ys) - Math.min(...ys),
		},
		createdAt: 0,
	} as InkStroke;
}

function acceleratingStroke(): InkStroke {
	const pts: Array<[number, number, number]> = [];
	let x = 0;
	for (let i = 0; i < 24; i++) {
		x += 1 + i * 0.9;
		pts.push([x, 40, i * 8]);
	}
	return stroke(pts);
}

afterEach(() => setInkShaping(true));

describe("the ink smoothing switch", () => {
	it("flips the flag it is asked to flip", () => {
		setInkShaping(false);
		expect(inkShapingEnabled()).toBe(false);
		setInkShaping(true);
		expect(inkShapingEnabled()).toBe(true);
	});

	it("changes the on-screen ribbon geometry of a stroke", () => {
		const s = acceleratingStroke();

		setInkShaping(true);
		const shaped = screenRibbon(s);

		setInkShaping(false);
		const plain = screenRibbon(s);

		expect(JSON.stringify(shaped)).not.toBe(JSON.stringify(plain));
	});

	it("the shaped stroke varies in width where the plain one does not", () => {
		const s = acceleratingStroke();

		const widthRange = (): number => {
			const ribbon = screenRibbon(s);
			const w = ribbon.map((p) => p.hw);
			return Math.max(...w) - Math.min(...w);
		};

		setInkShaping(false);
		const plain = widthRange();
		setInkShaping(true);
		const shaped = widthRange();

		expect(shaped).toBeGreaterThan(plain);
	});
});
