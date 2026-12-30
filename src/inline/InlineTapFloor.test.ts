import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { InkOverlayPlugin } from "./InkOverlay";
import { SelectionModel } from "../objects/SelectionModel";
import { DEFAULT_PEN, PenStyle } from "../ink/PenStyle";
import { PenSample } from "../input/PointerRouter";
import { resetTipModeForTest } from "./TipMode";
import { setPrediction } from "./StrokePrediction";
import { WetInkRenderer } from "../ink/WetInkRenderer";
import { setInkShaping } from "../ink/InkShape";

const LIVE_HW = 0.11;
const CONTACT_HW = 5;

function tip(x: number, y: number): PointerEvent {
	return { buttons: 1, button: 0, clientX: x, clientY: y, timeStamp: 0 } as unknown as PointerEvent;
}

function sample(x: number, y: number, pressure = 0.5): PenSample {
	return { x, y, pressure, timestamp: x, tiltX: 0, tiltY: 0 };
}

interface Rig {
	penDown(s: PenSample): void;
	penRaw(s: PenSample[]): void;
	asked: string[];
	widths: number[];
	clears(): number;
	ops: Array<"clear" | number>;
}

function makeRig(realFloor = false, realWet?: WetInkRenderer): Rig {
	const view = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	const asked: string[] = [];
	const widths: number[] = [];
	const ops: Array<"clear" | number> = [];
	let clears = 0;

	const wet = {
		shape: true,
		beginStroke: () => undefined,
		appendPoint: () => undefined,
		head: () => ({ from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, pressure: 0.5 }),
		liveHalfWidth: (_style: PenStyle, _pressure: number) => {
			asked.push("live");
			return LIVE_HW;
		},
		contactHalfWidth: (style: PenStyle, _pressure: number) => {
			asked.push("contact");
			return realFloor ? Math.max(LIVE_HW, style.baseWidth / 2) : CONTACT_HW;
		},
		liveWidthPx: () => 1,
	};

	view.mode = "ink";
	view.scale = 1;
	view.penCursorEl = null;
	view.router = null;
	view.mobileTools = null;
	view.penStyle = { ...DEFAULT_PEN };
	view.highlighterStyle = { ...DEFAULT_PEN };
	view.wet = realWet ?? wet;
	view.highlightWet = realWet ?? wet;
	view.predReal = [];
	view.predLastTail = [];
	view.view = { hasFocus: true, focus: () => undefined };
	view.frame = {
		locked: false,
		begin: () => undefined,
		end: () => undefined,
		cancel: () => undefined,
	};
	view.camera = {
		snapshot: { x: 0, y: 0, zoom: 1 },
		screenToWorld: (x: number, y: number) => ({ x, y }),
	};
	view.selection = new SelectionModel();
	view.tail = {
		configureInlineBacking: () => undefined,
		placeInline: () => undefined,
		restoreFullSurface: () => undefined,
		prepareLive: () => undefined,
		clear: () => {
			clears++;
			ops.push("clear");
		},
		drawHead: (
			_cam: unknown,
			_style: unknown,
			_from: unknown,
			_to: unknown,
			_pressure: number,
			hw: number
		) => {
			widths.push(hw);
			ops.push(hw);
		},
		draw: () => undefined,
	};

	view.syncCamera = () => undefined;
	view.captureProbeGeometry = () => undefined;
	view.recordPenDownState = () => undefined;
	view.redrawSelectionUI = () => undefined;
	view.ensurePenTools = () => undefined;
	view.startFrameTicker = () => undefined;
	view.probeSample = () => undefined;
	view.schedulePresentProbe = () => undefined;
	view.drawPredictedTail = () => undefined;

	const proto = InkOverlayPlugin.prototype as unknown as {
		penDown(this: unknown, s: PenSample, ev: PointerEvent): void;
		penRaw(this: unknown, s: PenSample[], ev: PointerEvent): void;
	};
	return {
		penDown: (s) => proto.penDown.call(view, s, tip(s.x, s.y)),
		penRaw: (s) => proto.penRaw.call(view, s, tip(0, 0)),
		asked,
		widths,
		clears: () => clears,
		ops,
	};
}

describe("the note surface's contact draw is floored and its moving draw is not", () => {
	beforeEach(() => {
		resetTipModeForTest();
		setPrediction(false);
	});
	afterEach(() => resetTipModeForTest());

	it("asks for the floored width at contact and the live width after", () => {
		const rig = makeRig();

		rig.penDown(sample(100, 100));
		rig.penRaw([sample(130, 130)]);
		rig.penRaw([sample(160, 160)]);

		expect(rig.asked[0]).toBe("contact");
		expect(rig.asked.slice(1)).not.toContain("contact");
		expect(rig.asked.slice(1)).toContain("live");
		expect(rig.widths[0]).toBe(CONTACT_HW);
		expect(rig.widths.length).toBeGreaterThan(1);
		expect(rig.widths.slice(1).every((w) => w === LIVE_HW)).toBe(true);
	});

	it("a tap that never moves is drawn once, at the floored width", () => {
		const rig = makeRig();

		rig.penDown(sample(100, 100));

		expect(rig.asked).toEqual(["contact"]);
		expect(rig.widths).toEqual([CONTACT_HW]);
		expect(rig.clears()).toBe(1);
	});

	it("draws a tap at exactly the nib whatever the pressure", () => {
		const nib = DEFAULT_PEN.baseWidth / 2;
		expect(LIVE_HW).toBeLessThan(nib);

		for (const pressure of [0, 0.05, 0.5, 0.9, 1]) {
			const rig = makeRig(true);

			rig.penDown(sample(100, 100, pressure));

			expect(rig.widths, `pressure ${pressure}`).toEqual([nib]);
		}
	});
});

function realWetLayer(): WetInkRenderer {
	const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
	const wet = new WetInkRenderer({ getContext: () => ctx } as unknown as HTMLCanvasElement, false);
	wet.smooth = true;
	return wet;
}

describe("a pen tap that rests keeps its contact dot until the lift", () => {
	beforeEach(() => {
		resetTipModeForTest();
		setPrediction(false);
	});
	afterEach(() => {
		resetTipModeForTest();
		setInkShaping(true);
	});

	for (const shaping of [true, false]) {
		it(`shaping ${shaping ? "on" : "off"}: a batch the builder takes nothing from leaves the dot at its contact width`, () => {
			setInkShaping(shaping);
			const rig = makeRig(false, realWetLayer());

			rig.penDown(sample(100, 100, 0.6));
			const contact = rig.ops[rig.ops.length - 1];
			expect(typeof contact, "the contact dot is drawn at pen-down").toBe("number");

			rig.penRaw([sample(100.05, 100, 0.62)]);

			expect(rig.ops.length, "the batch reached the head canvas").toBeGreaterThan(2);
			expect(rig.ops[rig.ops.length - 1], "the last head-canvas operation is the dot at its contact width").toBe(contact);
		});
	}
});
