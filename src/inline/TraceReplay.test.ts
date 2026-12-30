import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { setMouseInk } from "./MouseInk";
import { markPenSeen, resetPenToolsForTest } from "./PenToolsMode";
import {
	captureInlinePenTrace,
	clearInlinePenTrace,
	formatInlinePenTrace,
	InlinePenRouter,
	summarizeAcquisitions,
	TraceCapture,
} from "./InlinePenRouter";
import { analyzePointerDeliveryTrace } from "./PointerDeliveryTrace";
import { fakeEl, harness, installFakeWindow, penEvent, recorder } from "../../test/routerHarness";
import { replayTrace } from "../../test/replayTrace";

import chromiumStream from "../../test/traces/synthetic-chromium-stream.json";
import webkitStream from "../../test/traces/synthetic-webkit-stream.json";
import hoverOnly from "../../test/traces/synthetic-hover-only.json";
import surfacePenFirstReal from "../../test/traces/surface-pen-first-real.json";

const FIXTURE_MAP: Record<string, unknown> = {
	"synthetic-chromium-stream.json": chromiumStream,
	"synthetic-webkit-stream.json": webkitStream,
	"synthetic-hover-only.json": hoverOnly,
	"surface-pen-first-real.json": surfacePenFirstReal,
};
const fixture = (name: string): TraceCapture =>
	JSON.parse(JSON.stringify(FIXTURE_MAP[name])) as TraceCapture;

let uninstallWindow: () => void = () => {};
beforeAll(() => {
	uninstallWindow = installFakeWindow();
});
afterAll(() => {
	uninstallWindow();
});
afterEach(() => {
	clearInlinePenTrace();
	setMouseInk(false);
	resetPenToolsForTest();
	markPenSeen();
});

describe("capture: the trace records what the ink consumed", () => {
	beforeAll(() => setDiagnosticsEnabled(true));
	afterAll(() => setDiagnosticsEnabled(false));

	it("keeps fractional coordinates - the ink path uses them unrounded", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100, { x: 400.6, y: 300.4 }));
		h.fire(penEvent("pointerup", 120, { pressure: 0, buttons: 0 }));
		const cap = captureInlinePenTrace({ note: "test" });
		const down = cap.events.find((e) => e.type === "pointerdown");
		expect(down?.x).toBe(400.6);
		expect(down?.y).toBe(300.4);
	});

	it("guard row after a pen-down carries rect, scale, pan, offset and the sample onPenDown got - GH-32's diagnostic", () => {
		const el = fakeEl();
		const rec = recorder();
		new InlinePenRouter(
			el as unknown as HTMLElement,
			el as unknown as HTMLElement,
			rec.cb,
			() => 2,
			"none",
			() => ({ x: 3, y: 4 })
		);
		const fire = (ev: PointerEvent) => {
			const handler = el.handlers.get(ev.type);
			if (!handler) throw new Error(`router registered no handler for ${ev.type}`);
			handler(ev);
		};
		el.getBoundingClientRect = () => ({
			left: 12,
			top: 8,
			right: 812,
			bottom: 608,
			width: 800,
			height: 600,
			x: 12,
			y: 8,
		});
		const down = penEvent("pointerdown", 100, { x: 110, y: 220, offsetX: 50, offsetY: 100 });
		(down as unknown as { target: unknown }).target = el;
		fire(down);
		fire(penEvent("pointerup", 120, { pressure: 0, buttons: 0 }));
		const cap = captureInlinePenTrace({ note: "test" });
		const downIdx = cap.events.findIndex((e) => e.type === "pointerdown");
		const guardIdx = cap.events.findIndex(
			(e, i) => i > downIdx && e.type === "guard" && e.id === cap.events[downIdx]!.id && e.note.startsWith("geo ")
		);
		expect(guardIdx).toBeGreaterThan(downIdx);
		const row = cap.events[guardIdx]!;
		expect(row.note).toBe(
			"geo rect=(12.000,8.000) scale=2.000 pan=(3.000,4.000) offset=(50.000,100.000) tgt=1 sample=(47.500,104.000)"
		);
	});

	it("keeps every coalesced sample, not just the dispatched event", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		h.fire(
			penEvent("pointerrawupdate", 116, {
				coalescedSamples: [
					{ t: 104, x: 101.5, y: 100.2, pressure: 0.41 },
					{ t: 108, x: 103.1, y: 100.9, pressure: 0.44 },
					{ t: 112, x: 105.0, y: 101.7, pressure: 0.46 },
					{ t: 116, x: 106.4, y: 102.1, pressure: 0.47 },
				],
			})
		);
		h.fire(penEvent("pointerup", 124, { pressure: 0, buttons: 0 }));
		const cap = captureInlinePenTrace({ note: "test" });
		const raw = cap.events.find((e) => e.type === "pointerrawupdate");
		expect(raw?.cs).toHaveLength(4);
		expect(raw?.cs?.[2]).toMatchObject({ x: 105.0, y: 101.7 });
	});

	it("unknown fields on a capture survive the round trip a fixture takes", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointerup", 110, { pressure: 0, buttons: 0 }));
		const cap = captureInlinePenTrace({ note: "test" });
		const json = JSON.parse(JSON.stringify(cap));
		json.futureField = "from-2.0";
		json.events[0].futureNote = "kept";
		const back = JSON.parse(JSON.stringify(json)) as TraceCapture & {
			futureField?: string;
		};
		expect(back.futureField).toBe("from-2.0");
		expect((back.events[0] as { futureNote?: string }).futureNote).toBe("kept");
	});

	it("export analysis deduplicates the router's sample and annotation rows", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointerrawupdate", 116, { coalescedSamples: [
			{ t: 104, x: 101, y: 100, pressure: 0.4 },
			{ t: 112, x: 105, y: 101, pressure: 0.5 },
		] }));
		h.fire(penEvent("pointerup", 120, { pressure: 0, buttons: 0 }));
		const cap = captureInlinePenTrace({ note: "router" });
		const analysis = analyzePointerDeliveryTrace(cap.events, cap.traceMeta);
		expect(analysis.available).toBe(true);
		expect(analysis.streams.pointerrawupdate).toMatchObject({ parentCount: 1, sampleCount: 2 });
		expect(analysis.incomplete).toBe(false);
	});

	it("off/on without clear produces separate analysis epochs", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointerup", 110, { pressure: 0, buttons: 0 }));
		setDiagnosticsEnabled(false);
		setDiagnosticsEnabled(true);
		h.fire(penEvent("pointerdown", 200));
		h.fire(penEvent("pointerup", 210, { pressure: 0, buttons: 0 }));
		const cap = captureInlinePenTrace({ note: "epochs" });
		expect(cap.analysis?.epochs.length).toBe(2);
		expect(Object.keys(cap.analysis?.contacts ?? {})).toHaveLength(2);
	});

	it("records silent lift as annotation rather than a fabricated raw sample", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointerrawupdate", 110, { pressure: 0, buttons: 0 }));
		h.fire(penEvent("pointermove", 110, { pressure: 0, buttons: 0 }));
		const cap = captureInlinePenTrace({ note: "silent" });
		const silent = cap.events.find((event) => event.note.includes("SILENT LIFT"));
		expect(silent?.role).toBe("lifecycle");
		expect(silent?.termination).toBe("silent-lift");
		expect(cap.analysis?.incomplete).toBe(false);
	});
});

function nativeEvent(type: string): PointerEvent {
	let prevented = false;
	return {
		type,
		pointerType: undefined,
		preventDefault: () => void (prevented = true),
		stopPropagation: () => {},
		get defaultPrevented() {
			return prevented;
		},
	} as unknown as PointerEvent;
}

describe("suppressed native events: de-dupe bookkeeping stays behind the gate", () => {
	afterEach(() => setDiagnosticsEnabled(false));

	it("a type suppressed while OFF still gets its first trace line once ON", () => {
		setDiagnosticsEnabled(false);
		const h = harness();
		h.fire(penEvent("pointerdown", 100));

		h.fireWin(nativeEvent("click"));

		setDiagnosticsEnabled(true);
		h.fireWin(nativeEvent("click"));

		const events = captureInlinePenTrace({}).events;
		const suppressedLines = events.filter((e) => e.type === "suppressed");
		expect(suppressedLines).toHaveLength(1);
		expect(suppressedLines[0]?.note).toContain("click");
	});

	it("diagnostics OFF the whole time: no trace entry at all (unchanged)", () => {
		setDiagnosticsEnabled(false);
		const h = harness();
		h.fire(penEvent("pointerdown", 100));

		h.fireWin(nativeEvent("click"));

		expect(captureInlinePenTrace({}).events).toHaveLength(0);
	});

	it("SUMMARY carries the suppressed count, and it resets with the trace clear", () => {
		setDiagnosticsEnabled(true);
		const h1 = harness();
		h1.fire(penEvent("pointerdown", 100));
		h1.fireWin(nativeEvent("click"));
		h1.fireWin(nativeEvent("mousedown"));

		const before = formatInlinePenTrace();
		expect(before).toContain("2 native event(s) suppressed by the ownership guard");

		clearInlinePenTrace();

		const h2 = harness();
		h2.fire(penEvent("pointerdown", 200));
		h2.fireWin(nativeEvent("click"));

		const after = formatInlinePenTrace();
		expect(after).toContain("1 native event(s) suppressed by the ownership guard");
	});

	it("a new recording starts with the SAME router's de-dupe set empty", () => {
		setDiagnosticsEnabled(true);
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		h.fireWin(nativeEvent("click"));
		expect(
			captureInlinePenTrace({}).events.filter((e) => e.type === "suppressed")
		).toHaveLength(1);

		clearInlinePenTrace();
		h.fireWin(nativeEvent("click"));

		const lines = captureInlinePenTrace({}).events.filter((e) => e.type === "suppressed");
		expect(lines, "the type stayed de-duped from the previous recording").toHaveLength(1);
		expect(lines[0]?.note).toContain("click");
	});
});

const FIXTURES = [
	"synthetic-chromium-stream.json",
	"synthetic-webkit-stream.json",
	"surface-pen-first-real.json",
];

describe("replay invariants, every fixture", () => {
	for (const name of FIXTURES) {
		describe(name, () => {
			it("every claimed pointerdown becomes exactly one stroke", () => {
				const r = replayTrace(fixture(name));
				expect(r.strokes.length).toBe(r.counts.claimed);
			});

			it("no stroke ends without an up or a cancel", () => {
				const r = replayTrace(fixture(name));
				expect(r.endsSeen).toBeGreaterThanOrEqual(r.strokes.length);
			});

			it("acquisition counts match the replayed router's own trace", () => {
				const r = replayTrace(fixture(name));
				const again = summarizeAcquisitions(r.traceRows);
				expect(again.claimed).toBe(r.counts.claimed);
			});
		});
	}

	it("a hover-only sequence produces zero strokes", () => {
		const r = replayTrace(fixture("synthetic-hover-only.json"));
		expect(r.strokes.length).toBe(0);
		expect(r.counts.claimed).toBe(0);
	});
});

describe("goldens: counts and rounded bboxes, never full point arrays", () => {
	it("chromium stream", () => {
		const r = replayTrace(fixture("synthetic-chromium-stream.json"));
		expect(r.strokes.length).toBe(1);
		expect(r.strokes[0]!.points.length).toBe(6);
		const b = r.strokes[0]!.bbox;
		expect([Math.round(b.x), Math.round(b.y)]).toEqual([97, 97]);
	});

	it("webkit stream", () => {
		const r = replayTrace(fixture("synthetic-webkit-stream.json"));
		expect(r.strokes.length).toBe(1);
		expect(r.strokes[0]!.points.length).toBe(6);
	});

	it("surface pen, real device capture: one claimed stroke, densely sampled", () => {
		const r = replayTrace(fixture("surface-pen-first-real.json"));
		expect(r.counts.claimed).toBe(1);
		expect(r.strokes.length).toBe(1);
		expect(r.strokes[0]!.points.length).toBeGreaterThan(100);
	});
});
