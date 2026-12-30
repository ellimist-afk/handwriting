import { afterEach, describe, expect, it } from "vitest";
import type { PenStyle } from "../ink/PenStyle";
import type { InkStroke } from "../ink/Stroke";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";
import type { BandFit } from "./BoardBandFit";
import { BoardInkPath, type BoardHead, type BoardInkPathHost, type BoardWet } from "./BoardInkPath";
import { BoardPenRouter } from "./BoardPenRouter";

const SCALE = 2;
const ORIGIN = 100;
const REGION = { x0: -50, y0: -50, x1: 450, y1: 650 };

type Fields = Record<string, unknown>;

function fields(id: number, bx: number, by: number, t: number, more: Fields = {}): Fields {
	return { pointerId: id, clientX: bx * SCALE + ORIGIN, clientY: by * SCALE + ORIGIN, pressure: 0.5, timeStamp: t, pointerType: "pen", buttons: 1, button: 0, tiltX: 0, tiltY: 0, ...more };
}

const HOVER = { pressure: 0, buttons: 0 };

function domEv(type: string, f: Fields, coalesced?: Fields[]): Event {
	const e = new Event(type, { cancelable: true });
	for (const [k, v] of Object.entries(f)) Object.defineProperty(e, k, { value: v });
	if (coalesced) Object.defineProperty(e, "getCoalescedEvents", { value: () => coalesced });
	return e;
}

function wet(): BoardWet {
	return {
		shape: false,
		applyDpr: () => undefined,
		beginStroke: () => undefined,
		appendPoint: () => undefined,
		clear: () => undefined,
		clearStroke: () => undefined,
		contactHalfWidth: () => 1,
		liveWidthPx: () => 2,
		head: () => undefined,
		liveHalfWidth: () => 1,
		setDiscScreen: () => undefined,
	};
}

function head(): BoardHead {
	return { applyDpr: () => undefined, clear: () => undefined, clearAll: () => undefined, drawHead: () => undefined, draw: () => undefined, setDiscScreen: () => undefined } as BoardHead;
}

function rig(start: readonly InkStroke[] = []) {
	let strokes: readonly InkStroke[] = start;
	const host: BoardInkPathHost = {
		toBoard: (x, y) => ({ x: (x - ORIGIN) / SCALE, y: (y - ORIGIN) / SCALE }),
		scale: () => SCALE,
		dpr: () => 2,
		wetFit: () => ({ region: REGION, fit: { backingW: 1500, backingH: 2100, tx: 0, ty: 0, sx: 1, sy: 1 } as BandFit }),
		wet: () => wet(),
		head: () => head(),
		nib: () => ({ tool: "pen", color: "#112233", width: 2 }),
		style: (nib) => ({ color: nib.color, baseWidth: nib.width, minWidthFactor: 0.5 }) as PenStyle,
		strokes: () => strokes,
		save: (after) => void (strokes = after),
		record: () => undefined,
		redraw: () => undefined,
		live: () => undefined,
		eraserRadiusPx: () => 10,
		eraseWholeStrokes: () => true,
	};
	const path = new BoardInkPath(host);
	const frame = new EventTarget();
	const palm = { penStrokeStarted: () => undefined, penStrokeEnded: () => undefined, penHoverSeen: () => undefined, blocksNewTouch: () => false };
	new BoardPenRouter(frame, path, palm, () => 1000).mount();
	const send = (type: string, f: Fields, coalesced?: Fields[]) => frame.dispatchEvent(domEv(type, f, coalesced));
	const xs = () => strokes.flatMap((s) => s.points.map((p) => Math.round(p.x)));
	return { send, xs, strokes: () => strokes };
}

function shape(s: InkStroke): Record<string, unknown> {
	const { id: _id, createdAt: _createdAt, ...rest } = s as InkStroke & { createdAt?: unknown };
	return rest;
}

const TARGET: InkStroke = {
	id: "target",
	tool: "pen",
	color: "#000000",
	width: 2,
	points: [
		{ x: 40, y: -10, pressure: 0.5, t: 0 },
		{ x: 40, y: 10, pressure: 0.5, t: 8 },
	],
	bbox: { x: 40, y: -10, width: 0, height: 20 },
	createdAt: 0,
} as InkStroke;

afterEach(() => resetTipModeForTest());

describe("board pen samples: a silent lift keeps the contact samples its own row carried", () => {
	it("a lift row (Surface Slim Pen, no pointerup) whose list holds contact samples before its hover one keeps them", () => {
		const r = rig();
		r.send("pointerdown", fields(1, 0, 0, 0));
		r.send("pointermove", fields(1, 20, 0, 8), [fields(1, 10, 0, 4), fields(1, 20, 0, 8)]);
		r.send("pointermove", fields(1, 70, 0, 20, HOVER), [fields(1, 30, 0, 12), fields(1, 40, 0, 16), fields(1, 70, 0, 20, HOVER)]);
		expect(r.strokes()).toHaveLength(1);
		expect(r.xs(), "the lift row's contact samples are in the saved stroke, its hover sample is not").toEqual([0, 10, 20, 30, 40]);
	});

	it("control: the same contact samples on a contact row, then a pointerup, are kept", () => {
		const r = rig();
		r.send("pointerdown", fields(1, 0, 0, 0));
		r.send("pointermove", fields(1, 20, 0, 8), [fields(1, 10, 0, 4), fields(1, 20, 0, 8)]);
		r.send("pointermove", fields(1, 40, 0, 16), [fields(1, 30, 0, 12), fields(1, 40, 0, 16)]);
		r.send("pointerup", fields(1, 40, 0, 20, HOVER));
		expect(r.strokes()).toHaveLength(1);
		expect(r.xs()).toEqual([0, 10, 20, 30, 40]);
	});

	it("an eraser's lift row erases at the contact samples it carried", () => {
		setTipMode("eraser");
		const r = rig([TARGET]);
		r.send("pointerdown", fields(1, 0, 0, 0));
		r.send("pointermove", fields(1, 20, 0, 8), [fields(1, 10, 0, 4), fields(1, 20, 0, 8)]);
		r.send("pointermove", fields(1, 70, 0, 20, HOVER), [fields(1, 30, 0, 12), fields(1, 40, 0, 16), fields(1, 70, 0, 20, HOVER)]);
		expect(r.strokes().map((s) => s.id), "the stroke under the lift row's contact sample at x 40 is erased").toEqual([]);
	});

	it("control: an eraser whose lift row carries no contact sample at the stroke leaves it", () => {
		setTipMode("eraser");
		const r = rig([TARGET]);
		r.send("pointerdown", fields(1, 0, 0, 0));
		r.send("pointermove", fields(1, 20, 0, 8), [fields(1, 10, 0, 4), fields(1, 20, 0, 8)]);
		r.send("pointermove", fields(1, 70, 0, 20, HOVER), [fields(1, 25, 0, 12), fields(1, 70, 0, 20, HOVER)]);
		expect(r.strokes().map((s) => s.id)).toEqual(["target"]);
	});
});

describe("board pen samples: a stamp floor at the pen-down", () => {
	it("samples stamped before the pointerdown in the first move's list (approach samples on an iPad) are not added after the down point", () => {
		const r = rig();
		r.send("pointerdown", fields(1, 10, 0, 100));
		r.send("pointermove", fields(1, 30, 0, 108), [fields(1, 0, 0, 92, HOVER), fields(1, 5, 0, 96, HOVER), fields(1, 20, 0, 104), fields(1, 30, 0, 108)]);
		r.send("pointerup", fields(1, 30, 0, 112, HOVER));
		expect(r.strokes()).toHaveLength(1);
		expect(r.xs(), "the saved stroke does not run back to where the pen hovered before it landed").toEqual([10, 20, 30]);
	});

	it("control: the same stroke with no pre-down samples saves 10, 20, 30", () => {
		const r = rig();
		r.send("pointerdown", fields(1, 10, 0, 100));
		r.send("pointermove", fields(1, 30, 0, 108), [fields(1, 20, 0, 104), fields(1, 30, 0, 108)]);
		r.send("pointerup", fields(1, 30, 0, 112, HOVER));
		expect(r.xs()).toEqual([10, 20, 30]);
	});

	it("an eraser's first move erases nothing at the samples stamped before its pointerdown", () => {
		setTipMode("eraser");
		const r = rig([TARGET]);
		r.send("pointerdown", fields(1, 0, 0, 100));
		r.send("pointermove", fields(1, 20, 0, 108), [fields(1, 40, 0, 92, HOVER), fields(1, 10, 0, 104), fields(1, 20, 0, 108)]);
		r.send("pointerup", fields(1, 20, 0, 112, HOVER));
		expect(r.strokes().map((s) => s.id), "the stroke the eraser only hovered over before it landed stays").toEqual(["target"]);
	});

	it("control: the same sample stamped after the pointerdown erases", () => {
		setTipMode("eraser");
		const r = rig([TARGET]);
		r.send("pointerdown", fields(1, 0, 0, 100));
		r.send("pointermove", fields(1, 20, 0, 108), [fields(1, 40, 0, 102), fields(1, 10, 0, 104), fields(1, 20, 0, 108)]);
		r.send("pointerup", fields(1, 20, 0, 112, HOVER));
		expect(r.strokes()).toEqual([]);
	});
});

describe("board pen samples: repeats dropped by stamp", () => {
	it("a move list delivered twice (the iPad trace) does not draw the stretch twice", () => {
		const r = rig();
		r.send("pointerdown", fields(1, 0, 0, 0));
		const list = [fields(1, 10, 0, 4), fields(1, 20, 0, 8)];
		r.send("pointermove", fields(1, 20, 0, 8), list);
		r.send("pointermove", fields(1, 20, 0, 8), list);
		r.send("pointermove", fields(1, 30, 0, 12), [fields(1, 30, 0, 12)]);
		r.send("pointerup", fields(1, 30, 0, 16, HOVER));
		expect(r.xs(), "the saved stroke does not go back over 10..20 a second time").toEqual([0, 10, 20, 30]);
	});

	it("control: two samples sharing one stamp inside one list both ink", () => {
		const r = rig();
		r.send("pointerdown", fields(1, 0, 0, 0));
		r.send("pointermove", fields(1, 20, 0, 8), [fields(1, 10, 0, 8), fields(1, 20, 0, 8)]);
		r.send("pointermove", fields(1, 30, 0, 12), [fields(1, 30, 0, 12)]);
		r.send("pointerup", fields(1, 30, 0, 16, HOVER));
		expect(r.xs()).toEqual([0, 10, 20, 30]);
	});
});

describe("board pen samples: a plain stroke saves as it did before", () => {
	it("a plain stroke with coalesced lists and a pointerup saves the same stroke", () => {
		const r = rig();
		r.send("pointerdown", fields(1, 0, 0, 1000, { pressure: 0.3 }));
		r.send("pointermove", fields(1, 6, 2, 1008, { pressure: 0.45 }), [fields(1, 3, 1, 1004, { pressure: 0.4 }), fields(1, 6, 2, 1008, { pressure: 0.45 })]);
		r.send("pointermove", fields(1, 13, 5, 1016, { pressure: 0.6 }), [fields(1, 9, 3, 1012, { pressure: 0.5 }), fields(1, 13, 5, 1016, { pressure: 0.6 })]);
		r.send("pointermove", fields(1, 21, 9, 1024, { pressure: 0.55 }), [fields(1, 17, 7, 1020, { pressure: 0.6 }), fields(1, 21, 9, 1024, { pressure: 0.55 })]);
		r.send("pointermove", fields(1, 25, 10, 1028, { pressure: 0.5 }));
		r.send("pointerup", fields(1, 25, 10, 1032, HOVER));
		expect(r.strokes()).toHaveLength(1);
		expect(JSON.stringify(shape(r.strokes()[0]!))).toBe(PLAIN_BOARD_STROKE);
	});
});

const PLAIN_BOARD_STROKE =
	'{"tool":"pen","color":"#112233","width":2,"points":[{"x":0,"y":0,"pressure":0.3,"t":0,"tiltX":0,"tiltY":0},{"x":3,"y":1,"pressure":0.4,"t":4,"tiltX":0,"tiltY":0},{"x":6,"y":2,"pressure":0.45,"t":8,"tiltX":0,"tiltY":0},{"x":9,"y":3,"pressure":0.5,"t":12,"tiltX":0,"tiltY":0},{"x":13,"y":5,"pressure":0.6,"t":16,"tiltX":0,"tiltY":0},{"x":17,"y":7,"pressure":0.6,"t":20,"tiltX":0,"tiltY":0},{"x":21,"y":9,"pressure":0.55,"t":24,"tiltX":0,"tiltY":0},{"x":25,"y":10,"pressure":0.5,"t":28,"tiltX":0,"tiltY":0}],"bbox":{"x":-4,"y":-4,"width":33,"height":18},"pressureProfile":"exp7","pressureSensitivity":"on","gen":1}';
