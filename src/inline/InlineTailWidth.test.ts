import { beforeEach, describe, expect, it } from "vitest";
import { InkOverlayPlugin } from "./InkOverlay";
import { CameraState } from "../camera/coordinates";
import { DEFAULT_PEN, PenStyle } from "../ink/PenStyle";
import { InkPoint } from "../ink/Stroke";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { resetLatencyEstimate } from "../ink/LatencyEstimate";
import { PenSample } from "../input/PointerRouter";
import { setPrediction } from "./StrokePrediction";

describe("the note predicted tail takes the pressure the ribbon consumed", () => {
	const GAIN = 2;
	const RAW = 0.4;
	const GAINED = 0.8;
	const RAW_LATE = 0.9;
	const GAINED_LATE = 1;
	const MIN_DIST = 3;
	const CAM: CameraState = { x: 0, y: 0, zoom: 2 };
	const HISTORY: PenSample[] = Array.from({ length: 8 }, (_, i) => ({
		x: i * 6,
		y: 5,
		pressure: RAW,
		timestamp: i * 4,
		tiltX: 0,
		tiltY: 0,
	}));
	const PREDICTED: PenSample[] = [
		{ x: 46, y: 5, pressure: RAW, timestamp: 30, tiltX: 0, tiltY: 0 },
	];
	const LIVE_PX = 0.375;

	interface WidthAsk {
		zoom: number;
		style: PenStyle;
		pressure: number;
	}
	interface RawHarness {
		penRaw(samples: PenSample[], ev: PointerEvent): void;
	}
	interface Rig {
		view: RawHarness;
		consumed: number[];
		asks: WidthAsk[];
		draws: number[];
		setPredicted(samples: PenSample[]): void;
		rawMax(): number;
	}

	function makeRig(): Rig {
		const view = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
		const consumed: number[] = [];
		const asks: WidthAsk[] = [];
		const draws: number[] = [];
		let predicted: PenSample[] = PREDICTED;

		const builder = new StrokeBuilder("pen", DEFAULT_PEN.color, DEFAULT_PEN.baseWidth, MIN_DIST);
		builder.start(0);
		view.builder = builder;
		view.mode = "ink";
		view.activeStyle = { ...DEFAULT_PEN };
		view.strokeGain = GAIN;
		view.strokeRawMax = 0;
		view.rawLastMoveT = 0;
		view.rawLastMoveX = 0;
		view.rawLastMoveY = 0;
		view.predReal = [];
		view.predLastTail = [];
		view.presentProbePending = false;
		view.camera = {
			snapshot: CAM,
			screenToWorld: (x: number, y: number) => ({ x, y }),
		};
		view.router = { predictedSamples: () => predicted };
		view.view = {
			dom: { ownerDocument: { defaultView: { requestAnimationFrame: () => 0 } } },
		};
		view.activeWet = {
			appendPoint: (_cam: CameraState, _style: PenStyle, point: InkPoint) => {
				consumed.push(point.pressure);
			},
			head: () => undefined,
			liveWidthPx: (cam: CameraState, style: PenStyle, pressure: number) => {
				asks.push({ zoom: cam.zoom, style, pressure });
				return LIVE_PX;
			},
		};
		view.tail = {
			configureInlineBacking: () => undefined,
			placeInline: () => undefined,
			restoreFullSurface: () => undefined,
			prepareLive: () => undefined,
			clear: () => undefined,
			drawHead: () => undefined,
			draw: (
				_x: number,
				_y: number,
				_points: PenSample[],
				_color: string,
				widthPx: number
			) => {
				draws.push(widthPx);
			},
		};

		return {
			view: view as unknown as RawHarness,
			consumed,
			asks,
			draws,
			setPredicted: (s: PenSample[]) => {
				predicted = s;
			},
			rawMax: () => view.strokeRawMax as number,
		};
	}

	const EVENT = { timeStamp: 0 } as unknown as PointerEvent;

	beforeEach(() => {
		resetLatencyEstimate();
		setPrediction(true);
	});

	it("the tail is asked with the gained pressure, not the raw sample", () => {
		const rig = makeRig();
		expect(GAINED).not.toBeCloseTo(RAW);

		rig.view.penRaw(HISTORY, EVENT);

		expect(rig.consumed.length).toBeGreaterThan(0);
		expect(rig.consumed[rig.consumed.length - 1]).toBeCloseTo(GAINED);
		expect(rig.draws).toEqual([LIVE_PX]);

		expect(rig.asks).toHaveLength(1);
		expect(rig.asks[0]!.pressure).toBe(rig.consumed[rig.consumed.length - 1]);
		expect(rig.asks[0]!.pressure).not.toBeCloseTo(RAW);
		expect(rig.asks[0]!.zoom).toBe(CAM.zoom);
		expect(rig.asks[0]!.style.baseWidth).toBe(DEFAULT_PEN.baseWidth);
	});

	it("a sample the dedupe rejected never sizes the tail", () => {
		const rig = makeRig();
		rig.view.penRaw(HISTORY, EVENT);
		const consumedByRibbon = rig.consumed.length;

		const late: PenSample[] = [
			{ x: 44, y: 5, pressure: RAW_LATE, timestamp: 32, tiltX: 0, tiltY: 0 },
		];
		rig.setPredicted([{ x: 48, y: 5, pressure: RAW_LATE, timestamp: 36, tiltX: 0, tiltY: 0 }]);

		rig.view.penRaw(late, EVENT);

		expect(rig.consumed).toHaveLength(consumedByRibbon);
		expect(rig.draws).toHaveLength(2);
		expect(rig.asks).toHaveLength(2);
		expect(GAINED_LATE).not.toBeCloseTo(GAINED);
		expect(RAW_LATE).not.toBeCloseTo(GAINED);

		expect(rig.asks[1]!.pressure).toBe(rig.consumed[rig.consumed.length - 1]);
		expect(rig.asks[1]!.pressure).toBeCloseTo(GAINED);
		expect(rig.asks[1]!.pressure).not.toBeCloseTo(RAW_LATE);
		expect(rig.asks[1]!.pressure).not.toBeCloseTo(GAINED_LATE);
		expect(rig.rawMax()).toBeCloseTo(RAW_LATE);
	});
});
