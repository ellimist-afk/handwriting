import {
	captureInlinePenTrace,
	clearInlinePenTrace,
	summarizeAcquisitions,
	TraceCapture,
	TraceEntry,
} from "../src/inline/InlinePenRouter";
import { StrokeBuilder } from "../src/ink/StrokeBuilder";
import { InkStroke } from "../src/ink/Stroke";
import { PenSample } from "../src/input/PointerRouter";
import { diagnosticsEnabled, setDiagnosticsEnabled } from "../src/diag/DiagSwitch";
import { harness, penEvent } from "./routerHarness";

export interface ReplayResult {
	strokes: InkStroke[];
	counts: ReturnType<typeof summarizeAcquisitions>;
	traceRows: TraceEntry[];
	endsSeen: number;
}

const DISPATCHED = new Set([
	"pointerdown",
	"pointermove",
	"pointerrawupdate",
	"pointerup",
	"pointercancel",
]);

export function replayTrace(cap: TraceCapture): ReplayResult {
	clearInlinePenTrace();

	const wasEnabled = diagnosticsEnabled();
	setDiagnosticsEnabled(true);
	try {
		const h = harness();

		let builder: StrokeBuilder | null = null;
		const strokes: InkStroke[] = [];
		h.rec.cb.onPenDown = (sample: PenSample) => {
			builder = new StrokeBuilder("pen", "#000000", 2);
			builder.add(sample.x, sample.y, sample.pressure, sample.timestamp);
		};
		h.rec.cb.onPenRaw = (samples: PenSample[]) => {
			for (const s of samples) builder?.add(s.x, s.y, s.pressure, s.timestamp);
		};
		h.rec.cb.onPenUp = () => {
			const done = builder?.finish();
			if (done) strokes.push(done);
			builder = null;
		};

		let endsSeen = 0;
		let prevKey = "";
		for (const row of cap.events) {
			if (!DISPATCHED.has(row.type)) continue;
			const key = `${row.type}@${row.t}`;
			if (key === prevKey) continue;
			prevKey = key;
			if (row.type === "pointerup" || row.type === "pointercancel") endsSeen++;
			h.fire(
				penEvent(row.type, row.t, {
					x: row.x,
					y: row.y,
					pressure: row.pressure,
					buttons: row.buttons,
					pointerType: row.ptr || "pen",
					tiltX: row.tx,
					tiltY: row.ty,
					coalescedSamples: row.cs?.map((c) => ({
						t: c.t,
						x: c.x,
						y: c.y,
						pressure: c.p,
					})),
				})
			);
		}

		const traceRows = captureInlinePenTrace({}).events;
		return {
			strokes,
			counts: summarizeAcquisitions(traceRows),
			traceRows,
			endsSeen,
		};
	} finally {
		setDiagnosticsEnabled(wasEnabled);
	}
}
