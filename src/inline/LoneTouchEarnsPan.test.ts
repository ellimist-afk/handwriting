/**
 * A lone touch on a note that moves like a swipe pans, however wide the glass reads it; one that rests stays a palm.
 * Replays: his flick rows from two Helios reports, as touch radii (a pointer's width and height are twice that).
 * Real routers. Stubbed: callbacks, window, performance.now, and navigator for the Android and iPad cells.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { InlinePenRouter } from "./InlinePenRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { captureInlinePenTrace, clearInlinePenTrace } from "./InlinePenRouterTrace";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { fakeEl, installFakeWindow, penEvent, recorder, winHandlers } from "../../test/routerHarness";

let clock = 1000;
let undo: () => void;
const routers: InlinePenRouter[] = [];
beforeAll(() => {
	undo = installFakeWindow();
});
afterAll(() => undo());
beforeEach(() => {
	clock = 1000;
	vi.spyOn(performance, "now").mockImplementation(() => clock);
	resetPenToolsForTest();
	setDiagnosticsEnabled(true);
	clearInlinePenTrace();
});
afterEach(() => {
	for (const r of routers.splice(0)) r.dispose();
	setDiagnosticsEnabled(false);
	clearInlinePenTrace();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

/** One sample: ms since the down, x, y, radius x, radius y. */
type Row = [number, number, number, number, number];
/** A flick: its rows, its lift (ms since the down), and the pen before it: lift, last hover sample and leave, ms before the down. */
type Flick = { id: number; rows: Row[]; liftAt: number; penUp: number; penMove: number; penLeave: number };

/** His seven refused flicks, report a1062278 (Helios, build 1.5.5.7fc31dc9): each the only touch, the pen away. */
const FLICKS: Flick[] = [
	{ id: 187, liftAt: 299, penUp: 274, penMove: 263, penLeave: 194, rows: [[0,385.0,551.5,41.8,42.3],[8,376.5,536.0,41.0,42.3],[16,367.0,521.5,41.0,41.5],[32,357.5,507.5,41.3,41.8],[49,349.0,494.0,41.3,41.3],[66,341.0,481.5,41.3,40.8],[74,333.5,470.5,41.3,40.3],[91,327.5,461.0,40.8,40.0],[108,321.5,453.0,41.0,39.5],[124,315.0,446.0,40.5,38.5],[141,308.5,438.5,40.0,38.3],[149,301.0,432.0,40.3,38.0],[199,272.0,409.5,40.0,36.5],[216,259.0,401.0,40.3,36.5],[224,247.0,393.0,40.0,36.0]] },
	{ id: 188, liftAt: 204, penUp: 950, penMove: 938, penLeave: 869, rows: [[0,407.5,563.5,42.3,53.5],[7,398.5,536.0,42.3,52.8],[15,385.0,506.0,42.0,52.3],[32,368.5,477.0,42.0,51.8],[48,350.5,451.5,42.0,50.8],[57,328.5,417.5,42.3,50.3],[65,325.5,419.0,42.0,49.5],[73,320.5,417.0,42.8,48.8],[82,314.5,413.0,42.5,47.8],[90,307.0,407.5,42.5,47.0],[98,298.0,401.5,42.5,46.5],[107,288.5,394.5,42.5,46.0],[115,277.5,387.5,43.0,44.8],[123,267.5,380.0,43.0,44.3],[132,257.0,373.5,43.0,43.5],[140,248.0,367.5,43.0,43.0],[148,240.0,362.5,43.0,42.5],[157,232.5,358.0,42.8,42.0],[165,226.5,354.0,42.8,40.8],[173,220.5,351.0,42.8,40.5],[182,214.0,348.0,43.0,40.0],[190,207.5,345.0,42.3,39.0],[198,201.0,342.0,41.8,38.3]] },
	{ id: 189, liftAt: 257, penUp: 1488, penMove: 1476, penLeave: 1407, rows: [[0,441.0,632.0,32.0,42.5],[11,439.5,627.0,32.5,43.3],[19,437.0,616.0,33.0,43.8],[27,432.5,598.5,33.5,43.8],[35,426.0,577.5,34.0,43.8],[44,418.0,554.5,34.0,43.0],[52,409.5,532.0,34.3,43.0],[60,400.5,511.5,34.8,43.0],[69,391.5,493.5,34.3,42.5],[77,383.5,479.0,35.0,42.5],[86,375.5,467.0,35.3,42.5],[94,367.5,457.0,35.5,42.0],[102,360.0,448.0,36.0,42.0],[110,352.5,439.5,35.8,42.0],[119,345.0,431.5,36.0,41.5],[127,336.5,423.5,35.8,41.5],[135,328.5,415.5,36.0,41.0],[144,320.0,407.5,36.3,40.5],[152,311.5,400.5,36.8,40.3]] },
	{ id: 190, liftAt: 296, penUp: 2114, penMove: 2103, penLeave: 2034, rows: [[0,442.5,676.5,31.8,42.8],[18,440.0,668.5,32.0,42.8],[26,438.0,660.0,32.0,42.5],[34,435.0,648.0,32.5,43.3],[42,432.0,633.5,32.8,43.3],[51,427.5,617.0,32.5,43.3],[59,422.0,598.5,32.5,43.0],[67,416.0,578.5,32.3,43.0],[76,409.0,558.5,32.8,43.0],[84,401.0,538.0,33.5,43.3],[92,393.0,518.5,33.3,42.5],[101,385.5,501.0,33.5,42.5],[109,378.5,485.5,33.5,42.5],[117,371.0,471.5,34.0,42.0],[126,364.0,458.5,34.5,42.0],[134,356.5,445.5,34.3,42.0],[142,349.0,433.5,34.8,41.5],[151,341.5,421.5,35.0,41.3],[159,333.0,409.0,35.3,40.5],[167,324.5,397.5,35.8,40.3],[176,316.0,386.0,36.3,40.3],[184,307.0,375.0,36.3,40.0]] },
	{ id: 191, liftAt: 249, penUp: 2771, penMove: 2759, penLeave: 2690, rows: [[0,470.0,607.5,32.3,42.8],[11,469.0,604.5,32.0,42.8],[19,466.0,598.0,32.0,42.5],[28,462.0,587.0,32.5,42.8],[36,456.5,573.0,32.5,42.8],[44,451.0,556.5,32.5,42.8],[52,444.0,538.5,33.0,42.5],[61,436.5,520.5,33.5,42.8],[69,429.0,502.0,33.5,42.5],[78,420.5,483.5,33.3,42.0],[86,412.0,466.0,33.8,42.3],[94,402.5,448.5,33.8,42.3],[102,393.0,432.0,33.5,41.8],[111,382.5,415.5,33.8,41.8],[119,371.5,400.0,33.8,41.3],[127,360.5,385.5,33.8,41.3],[136,350.0,372.5,34.3,40.8],[144,339.5,360.5,34.0,40.3],[152,330.0,350.0,33.8,40.0]] },
	{ id: 193, liftAt: 366, penUp: 4304, penMove: 4293, penLeave: 4224, rows: [[0,461.5,603.5,31.8,42.5],[19,459.5,602.0,31.5,42.5],[27,458.0,598.5,31.8,42.8],[36,455.5,593.5,32.0,42.3],[44,453.5,586.5,32.0,42.0],[52,451.0,577.5,32.5,42.0],[61,448.0,567.5,32.5,42.3],[69,445.0,555.5,32.5,42.3],[77,441.0,542.5,33.0,42.3],[86,436.5,528.0,33.0,41.8],[94,432.0,512.0,32.8,41.8],[102,427.0,496.0,33.3,41.8],[111,422.0,479.5,33.3,41.8],[119,416.5,462.5,33.3,42.0],[127,411.5,446.5,33.8,42.0],[136,406.0,431.0,33.5,42.0],[144,400.5,416.0,34.0,42.0],[152,395.5,402.0,34.0,42.0],[161,390.5,389.0,34.3,41.5],[169,386.0,377.5,34.3,41.0],[177,382.5,366.5,34.5,41.0],[186,379.5,357.0,34.5,41.3],[194,376.5,348.5,34.8,41.3],[202,374.0,340.5,35.0,41.3],[211,371.0,333.0,35.3,41.0],[219,368.0,325.0,35.8,40.5],[227,365.0,317.0,35.8,40.0],[236,361.5,309.0,36.0,40.0],[244,357.5,301.0,36.3,40.5],[252,353.0,293.0,36.8,40.0]] },
	{ id: 195, liftAt: 341, penUp: 5437, penMove: 5426, penLeave: 5357, rows: [[0,342.5,299.0,41.8,32.0],[11,345.0,300.5,41.0,32.0],[19,349.0,304.5,41.3,32.5],[28,355.5,310.0,40.8,32.5],[36,362.0,316.5,41.0,32.5],[44,369.0,323.5,40.8,33.0],[53,376.5,331.5,40.5,33.0],[61,384.5,340.0,40.5,33.0],[69,393.0,349.5,40.5,33.3],[78,402.0,359.5,40.8,33.3],[86,411.0,370.0,40.3,33.8],[94,420.5,381.0,40.3,34.3],[111,438.5,404.5,40.0,34.5],[136,461.5,439.5,40.0,35.3],[294,499.0,519.5,37.0,40.0],[303,499.5,521.0,37.5,40.0],[311,499.5,522.0,37.8,40.3],[319,500.0,523.0,38.0,40.5],[328,500.0,523.5,37.0,40.0]] },
];

/** His finger 244 ms after a pen lift, report c5dc8b1b (Helios, build 1.5.5.7fc31dc9): 63.5 x 64 px across, held by the lift tail. */
const TAIL_FINGER: Flick = { id: 139, liftAt: 360, penUp: 243, penMove: 209, penLeave: 168, rows: [[0,448.5,590.0,31.8,32.0],[6,446.0,587.5,32.3,32.5],[14,439.5,578.5,32.3,32.5],[31,430.5,568.0,32.5,32.3],[47,421.5,556.5,32.5,32.3],[64,411.0,546.5,33.0,32.5],[81,401.5,537.0,33.0,32.0],[89,393.5,529.5,33.0,32.0],[106,386.5,523.0,32.8,31.8],[122,380.0,518.5,33.3,31.8],[139,375.5,515.0,33.3,31.3],[156,372.0,511.5,33.3,31.0],[164,368.0,508.5,33.0,30.8],[181,362.0,504.0,33.0,30.5],[197,356.0,499.0,33.5,30.0],[214,347.0,493.0,33.3,30.3],[231,337.5,486.0,33.3,29.8],[247,325.0,478.5,33.3,29.3],[256,312.0,470.5,33.0,29.3],[272,299.5,463.5,33.0,29.0],[289,289.0,458.0,33.5,28.5],[306,279.0,453.0,33.5,28.8],[322,270.0,448.5,33.5,28.3],[331,263.0,445.0,33.3,28.5],[347,257.0,442.5,33.0,28.8]] };

/** Straight-line moves every 8 ms from `a` to `b` (ms since the down, then x, y), at one size. */
function line(a: [number, number, number], b: [number, number, number], rx: number, ry: number): Row[] {
	const out: Row[] = [];
	for (let t = a[0] + 8; t < b[0]; t += 8) {
		const k = (t - a[0]) / (b[0] - a[0]);
		out.push([t, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, rx, ry]);
	}
	return out;
}

/** Row `i` of `rows`; a missing one is a bug in the cell. */
function row(rows: Row[], i: number): Row {
	const r = rows[i];
	if (r === undefined) throw new Error(`no row ${i}`);
	return r;
}

/** His flick `i`; a missing one is a bug in the cell. */
function flick(i: number): Flick {
	const f = FLICKS[i];
	if (f === undefined) throw new Error(`no flick ${i}`);
	return f;
}

/**
 * His finger id 192, report a1062278: lands at 31.5 x 21.25, pans, reads radius 40 at 411 ms and his pan stopped there;
 * it lifted at 741 ms. The trace keeps no finger points before 411 ms or after 420 ms: those moves are straight lines.
 */
const GROWN: Flick = {
	id: 192,
	liftAt: 741,
	penUp: 3279,
	penMove: 3268,
	penLeave: 3199,
	rows: [
		[0, 378, 389, 31.5, 21.25],
		...line([0, 378, 389], [411, 477.5, 552], 31.5, 21.25),
		[411, 477.5, 552, 33.5, 40],
		[420, 469, 530.5, 33.8, 40],
		...line([420, 469, 530.5], [741, 301, 258], 33.8, 40),
	],
};

const TOP = 5000;
const LEFT = 5000;

/** A note pane's router on a page that scrolls both ways. */
function pane() {
	const el = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
	Object.assign(el, {
		clientWidth: 800,
		clientHeight: 600,
		scrollWidth: 100_000,
		scrollHeight: 100_000,
		scrollTo(o: { left: number; top: number }) {
			el.scrollLeft = o.left;
			el.scrollTop = o.top;
		},
	});
	el.scrollLeft = LEFT;
	el.scrollTop = TOP;
	const pinches: string[] = [];
	const rec = recorder();
	const router = new InlinePenRouter(
		el as unknown as HTMLElement,
		el as unknown as HTMLElement,
		{ ...rec.cb, fingerInk: () => false, penOff: () => false, penLeaveEndsHoverHold: () => true, onPinch: (p: string) => pinches.push(p) } as never,
		() => 1
	);
	routers.push(router);
	router.setCanvasMomentumDisabled(true);
	const send = (type: string, pointerType: string, id: number, x: number, y: number, buttons: number, extra: Record<string, unknown> = {}) => {
		el.handlers.get(type)!({
			...penEvent(type, clock, { pointerId: id, pointerType, x, y, pressure: buttons ? 0.5 : 0, buttons }),
			...extra,
		} as unknown as PointerEvent);
	};
	const live = new Set<number>();
	const native = (type: string, id: number, rx: number, ry: number) => {
		if (type === "touchstart") live.add(id);
		else if (type !== "touchmove") live.delete(id);
		winHandlers.get(type)?.({
			type,
			target: el,
			changedTouches: [{ identifier: 500 + id, touchType: "direct", radiusX: rx, radiusY: ry }],
			touches: [...live].map((i) => ({ identifier: 500 + i, touchType: "direct" })),
			preventDefault() {},
			stopPropagation() {},
		} as unknown as Event);
	};
	const NATIVE: Record<string, string> = { pointerdown: "touchstart", pointermove: "touchmove", pointerup: "touchend" };
	/** One touch sample at the clock as it stands; `isPrimary` as the browser sets it: no other touch on the glass. */
	const touch = (type: string, id: number, x: number, y: number, rx: number, ry: number) => {
		const isPrimary = type === "pointerdown" ? live.size === 0 : live.size === 1 && live.has(id);
		send(type, "touch", id, x, y, type === "pointerup" ? 0 : 1, { width: rx * 2, height: ry * 2, isPrimary });
		native(NATIVE[type] ?? type, id, rx, ry);
	};
	/** Plays `rows` from the clock as it stands: the down at the first row, a move per row after; lifts at `liftAt` if given. */
	const play = (id: number, rows: Row[], liftAt?: number) => {
		const t0 = clock;
		rows.forEach((r, i) => {
			clock = t0 + r[0];
			touch(i === 0 ? "pointerdown" : "pointermove", id, r[1], r[2], r[3], r[4]);
		});
		if (liftAt !== undefined) {
			const last = row(rows, rows.length - 1);
			clock = t0 + liftAt;
			touch("pointerup", id, last[1], last[2], last[3], last[4]);
		}
	};
	/** One pen stroke that lifts at the clock as it stands plus 32 ms; returns the lift. */
	const write = (): number => {
		send("pointerdown", "pen", 9, 200, 200, 1);
		clock += 16;
		send("pointermove", "pen", 9, 220, 210, 1);
		clock += 16;
		send("pointerup", "pen", 9, 220, 210, 0);
		expect(rec.downs, "premise: the pen wrote").toBeGreaterThan(0);
		return clock;
	};
	const hover = () => send("pointermove", "pen", 9, 230, 215, 0);
	const leave = () => send("pointerleave", "pen", 9, 240, 220, 0, { relatedTarget: null });
	/** His pen before a flick: the lift, the last hover sample, the leave; the clock then stands at the flick's down. */
	const penBefore = (f: Flick) => {
		const lift = write();
		clock = lift + f.penUp - f.penMove;
		hover();
		clock = lift + f.penUp - f.penLeave;
		leave();
		clock = lift + f.penUp;
	};
	return { el, router, rec, pinches, send, touch, play, write, hover, leave, penBefore, top: () => el.scrollTop as number, left: () => el.scrollLeft as number };
}

const notes = (type: string): string[] => captureInlinePenTrace({}).events.filter((r) => r.type === type).map((r) => r.note);
const earnedRows = (): string[] => captureInlinePenTrace({}).events.map((r) => r.note).filter((n) => /earned its pan alone/.test(n));

/** The page moved with the finger from its down to `rows[upTo]`, one to one, both ways. */
function expectFollowed(p: ReturnType<typeof pane>, rows: Row[], upTo = rows.length - 1) {
	const [, x0, y0] = row(rows, 0);
	const [, x1, y1] = row(rows, upTo);
	expect(p.top() - TOP, "the page moved with the finger, up and down").toBeCloseTo(y0 - y1, 0);
	expect(p.left() - LEFT, "the page moved with the finger, side to side").toBeCloseTo(x0 - x1, 0);
}

/** Rows that rest under `restPx` of travel to `restMs`, then move 150 px up in 8 ms steps. */
function restThenSweep(rx: number, ry: number, restMs: number, restPx: number): Row[] {
	const rows: Row[] = [[0, 400, 500, rx, ry]];
	for (let t = 16; t <= restMs; t += 16) rows.push([t, 400, 500 - (restPx * t) / restMs, rx, ry]);
	for (let i = 1; i <= 10; i++) rows.push([restMs + 8 * i, 400, 500 - restPx - 15 * i, rx, ry]);
	return rows;
}

describe("his seven flicks, each the only touch with the pen away, pan", () => {
	it.each(FLICKS.map((f) => [f.id, f] as const))("finger %i: the page follows it to its lift, and one row says it earned its pan", (_id, f) => {
		const p = pane();
		p.penBefore(f);
		p.play(f.id, f.rows, f.liftAt);
		expectFollowed(p, f.rows);
		expect(p.pinches).toEqual([]);
		const rows = earnedRows();
		expect(rows, "one row for the pan").toHaveLength(1);
		expect(rows[0], "the row gives the contact's size and the ms to 18 px").toMatch(/\d+ px across, \d+ ms to 18 px/);
	});
});

describe("his finger 192: a lone pan with the pen away goes on when the touch grows to palm size", () => {
	it("lands at 31.5 x 21.25, reads radius 40 at 411 ms: the page follows it to its lift", () => {
		const p = pane();
		p.penBefore(GROWN);
		const t0 = clock;
		const grew = GROWN.rows.findIndex((r) => r[0] === 411);
		p.play(GROWN.id, GROWN.rows.slice(0, grew + 1));
		expect(p.top(), "premise: it panned before it grew").not.toBe(TOP);
		const at = { top: p.top(), left: p.left() };
		for (const r of GROWN.rows.slice(grew + 1)) {
			clock = t0 + r[0];
			p.touch("pointermove", GROWN.id, r[1], r[2], r[3], r[4]);
		}
		// From the grow to the last move the page moves with the finger, one to one, both ways.
		const g = row(GROWN.rows, grew);
		const end = row(GROWN.rows, GROWN.rows.length - 1);
		expect(p.top() - at.top, "the page moved with the finger after it grew, up and down").toBeCloseTo(g[2] - end[2], 0);
		expect(p.left() - at.left, "the page moved with the finger after it grew, side to side").toBeCloseTo(g[1] - end[1], 0);
	});

	it("a second finger lands after it grew: the pan stops where it is and nothing pinches", () => {
		const p = pane();
		p.penBefore(GROWN);
		const t0 = clock;
		const upTo = GROWN.rows.findIndex((r) => r[0] === 420);
		p.play(GROWN.id, GROWN.rows.slice(0, upTo + 1));
		const at = { top: p.top(), left: p.left() };
		clock = t0 + 428;
		p.touch("pointerdown", 7, 500, 300, 16, 16);
		for (const r of GROWN.rows.slice(upTo + 1, upTo + 10)) {
			clock = t0 + r[0];
			p.touch("pointermove", GROWN.id, r[1], r[2], r[3], r[4]);
		}
		expect({ top: p.top(), left: p.left() }, "the page stays where the grown touch left it").toEqual(at);
		expect(p.pinches, "no pinch").toEqual([]);
	});
});

describe("his finger 244 ms after a pen lift, 64 px across, 18 px at 31 ms, pans", () => {
	it("c5dc8b1b finger 139: the page follows it to its lift", () => {
		const p = pane();
		p.penBefore(TAIL_FINGER);
		p.play(TAIL_FINGER.id, TAIL_FINGER.rows, TAIL_FINGER.liftAt);
		expectFollowed(p, TAIL_FINGER.rows);
		expect(earnedRows(), "one row for the pan").toHaveLength(1);
	});
});

describe("controls: what stays a palm", () => {
	it("pen away: a lone 42.3 x 53.5 touch that rests 400 ms, then sweeps 150 px: the page stays", () => {
		const p = pane();
		p.penBefore(flick(1));
		const rows = restThenSweep(42.3, 53.5, 400, 10);
		p.play(1, rows, row(rows, rows.length - 1)[0] + 8);
		expect(p.top(), "the page stays").toBe(TOP);
		expect(p.left()).toBe(LEFT);
	});

	it("pen just lifted: a lone 64 px touch that reaches 18 px at 80 ms, then sweeps on: the page stays", () => {
		const p = pane();
		p.penBefore(TAIL_FINGER);
		const rows = restThenSweep(31.8, 32, 72, 10);
		p.play(1, rows, row(rows, rows.length - 1)[0] + 8);
		expect(p.top(), "the page stays").toBe(TOP);
		expect(earnedRows()).toEqual([]);
	});

	it("pen hovering: a lone 64 px touch that reaches 18 px at 80 ms, then sweeps on: the page stays", () => {
		const p = pane();
		p.write();
		clock += 400;
		p.hover();
		clock += 8;
		const rows = restThenSweep(31.8, 32, 72, 10);
		p.play(1, rows, row(rows, rows.length - 1)[0] + 8);
		expect(p.top(), "the page stays").toBe(TOP);
	});

	it("pen just lifted: a lone 42.3 x 53.5 touch that reaches 18 px at 80 ms, then sweeps on: the page stays", () => {
		const p = pane();
		p.penBefore(TAIL_FINGER);
		const rows = restThenSweep(42.3, 53.5, 72, 10);
		p.play(1, rows, row(rows, rows.length - 1)[0] + 8);
		expect(p.top(), "the page stays").toBe(TOP);
	});

	it("a 64 px touch and a 42.3 x 53.5 touch that land while the pen writes never pan, swept at once after the lift", () => {
		for (const [rx, ry] of [[31.8, 32], [42.3, 53.5]] as const) {
			const p = pane();
			p.send("pointerdown", "pen", 9, 200, 200, 1);
			clock += 8;
			p.touch("pointerdown", 1, 400, 500, rx, ry);
			clock += 8;
			p.send("pointerup", "pen", 9, 200, 200, 0);
			p.leave();
			for (let i = 1; i <= 10; i++) {
				clock += 8;
				p.touch("pointermove", 1, 400, 500 - 15 * i, rx, ry);
			}
			expect(p.top(), `the page stays (radius ${rx} x ${ry})`).toBe(TOP);
			p.touch("pointerup", 1, 400, 350, rx, ry);
		}
	});

	it("pen away: a second finger lands before the lone palm moves 18 px: the palm sweeps 150 px and the page stays, no pinch", () => {
		const p = pane();
		p.penBefore(flick(1));
		const t0 = clock;
		p.play(1, [[0, 400, 500, 42.3, 53.5], [8, 400, 498, 42.3, 53.5]]);
		clock = t0 + 16;
		p.touch("pointerdown", 2, 700, 100, 16, 16);
		for (let i = 1; i <= 10; i++) {
			clock = t0 + 16 + 8 * i;
			p.touch("pointermove", 1, 400, 498 - 15 * i, 42.3, 53.5);
		}
		expect(p.top(), "the palm moved nothing").toBe(TOP);
		expect(p.pinches).toEqual([]);
	});

	it("pen away: a lone palm earns its pan, then a second finger lands: the pan stops where it is, no pinch", () => {
		const p = pane();
		const f = flick(1);
		p.penBefore(f);
		const t0 = clock;
		p.play(f.id, f.rows.slice(0, 6));
		expectFollowed(p, f.rows, 5);
		const at = { top: p.top(), left: p.left() };
		clock = t0 + 60;
		p.touch("pointerdown", 2, 700, 100, 16, 16);
		for (const r of f.rows.slice(6)) {
			clock = t0 + r[0];
			p.touch("pointermove", f.id, r[1], r[2], r[3], r[4]);
		}
		expect({ top: p.top(), left: p.left() }, "the page stays where the palm left it").toEqual(at);
		expect(p.pinches).toEqual([]);
	});

	it("pen away: a lone palm earns its pan, then the pen lands: the pan stops where it is", () => {
		const p = pane();
		const f = flick(1);
		p.penBefore(f);
		const t0 = clock;
		p.play(f.id, f.rows.slice(0, 6));
		expectFollowed(p, f.rows, 5);
		const at = { top: p.top(), left: p.left() };
		clock = t0 + 60;
		p.send("pointerdown", "pen", 9, 600, 300, 1);
		for (const r of f.rows.slice(6)) {
			clock = t0 + r[0];
			p.touch("pointermove", f.id, r[1], r[2], r[3], r[4]);
		}
		expect({ top: p.top(), left: p.left() }, "the page stays where the palm left it").toEqual(at);
	});
});

describe("Android and iPad, whose touch sizes the palm rules do not trust: as before", () => {
	it("Android: his 64 px finger 244 ms after the lift, 18 px at 31 ms: held, the page stays", () => {
		vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 14; Tab) AppleWebKit/537.36 Chrome/131 Safari/537.36", platform: "Linux armv8l", maxTouchPoints: 10 });
		const p = pane();
		p.penBefore(TAIL_FINGER);
		p.play(TAIL_FINGER.id, TAIL_FINGER.rows, TAIL_FINGER.liftAt);
		expect(p.top(), "the page stays").toBe(TOP);
		expect(notes("pointerup").join(" | "), "the size held it, as before").toMatch(/contact 64 px over 50/);
	});

	it("iPad: a 64 px finger just after the lift that reaches 18 px at 80 ms earns its pan, as before", () => {
		vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15", platform: "MacIntel", maxTouchPoints: 5 });
		const p = pane();
		p.penBefore(TAIL_FINGER);
		const rows = restThenSweep(31.8, 32, 72, 10);
		p.play(1, rows, row(rows, rows.length - 1)[0] + 8);
		expect(p.top(), "the page moved").not.toBe(TOP);
	});
});
