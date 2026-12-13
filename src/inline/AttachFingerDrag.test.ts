/**
 * A finger moves the selection (the Attach rethink, commit B). A lone finger landing on the selection (its padded box,
 * a handle, the Attach button or a pin) is held by the router: nothing claims it at the down, no ink, no pan, no lasso.
 * Past the router's own tap limit (TAP_MAX_MOVE_PX) the selection claims it from where it landed, so the box moves by
 * the whole delta; a lift inside the limit is today's tap. A second finger, a palm, a palm-sized contact and a
 * pointercancel each leave the box where it started.
 *
 * The real InlinePenRouter on a fake scroller, wired to the bare overlay of attachTapRig.test.util.ts: claimTouch is the
 * overlay's selectionTouchClaim, as InkOverlayLifecycle wires it; onPenDown the overlay's real penDown; onPenRaw the lasso
 * move (penRaw's lasso branch); onPenUp the lasso lift, or the real penUp for a pointercancel or no event (a pen
 * landing while the finger holds the contact: the router's commitFingerInkForPenPreemption).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { InlinePenRouter } from "./InlinePenRouter";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { TAP_MAX_MOVE_PX } from "../input/PointerRouter";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { doc, line, noteStrokes, strokeOf, tapRig, type RigOpts } from "./attachTapRig.test.util";
import { fakeEl, installFakeWindow, penEvent, recorder } from "../../test/routerHarness";
import { attachPinsOf } from "./AttachDecoration";
import { attachButtonPoint } from "./LassoTransform";
import { SELECTION_GRAB_PAD } from "./InkOverlayConstants";
import { setTipMode, tipMode } from "./TipMode";
import { StrokeIndex } from "../ink/StrokeIndex";
import { fingerInkEligible } from "./FingerInk";
import { invertInkOp, type InkOp } from "./InkHistory";
import type { TransactionSpec } from "@codemirror/state";
import { captureInlinePenTrace, clearInlinePenTrace } from "./InlinePenRouterTrace";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";

type Bounds = { x: number; y: number; width: number; height: number };

let restore: () => void;
beforeAll(() => {
	restore = installFakeWindow();
});
afterAll(() => restore());

const G1 = ["c1", "c2"];
/** The free line moved up to line 7, inside the fake scroller's 600 px: x 10..170 at y 260. */
const FREE = { x: 90, y: 260 };
/** Inside g1's ring, clear of its strokes (AttachFingerSelect's IN_G1_CIRCLE). */
const IN_G1 = { x: 150, y: 96 };

function dragRig(path: string, opts: RigOpts = {}) {
	const strokes = noteStrokes().map((s) => (s.id === "free" ? line("free", 10, 260, 160) : s));
	const r = tapRig(path, { strokes, ...opts });
	Object.assign((r.overlay as unknown as { view: object }).view, {
		scaleY: 1,
		hasFocus: true,
		focus: () => {},
		lineBlockAt: () => ({ top: 80, bottom: 120 }),
		lineBlockAtHeight: (h: number) => {
			const l = doc.line(Math.max(1, Math.min(doc.lines, Math.floor(h / 40) + 1)));
			return { from: l.from, to: l.to, top: (l.number - 1) * 40, bottom: l.number * 40 };
		},
		requestMeasure: (req: { read: () => unknown; write: (m: unknown) => void }) => req.write(req.read()),
	});
	const wetDowns: unknown[] = [];
	const wet = { shape: true, beginStroke: (...a: unknown[]) => void wetDowns.push(a), contactHalfWidth: () => 1, clear: () => {} };
	Object.assign(r.overlay, {
		fontZoom: 1,
		followRefAt: () => ({ x: 3, y: 200 }),
		endLiveGestureForHistory: () => {},
		repaintPath: () => {},
		lineAnchorsMoved: () => {},
		currentIndexes: () => [],
		frontierCache: { invalidate: () => {} },
		// penDown's own reach into the editor, the strip and the probe: none is the subject.
		mode: "ink", router: null, mobileTools: null, penCursorEl: null,
		penStyle: { ...DEFAULT_PEN }, highlighterStyle: { ...DEFAULT_PEN }, wet, highlightWet: wet, predReal: [], predLastTail: [],
		frame: { locked: false, begin: () => {}, end: () => {}, cancel: () => {} },
		syncCamera: () => {}, captureProbeGeometry: () => {}, recordPenDownState: () => {}, startFrameTicker: () => {},
		ensurePenTools: () => {}, probeSample: () => {}, showEraserCursor: () => {},
		// The pointercancel teardown's reach past the selection (cancelFingerInkForPinch): none is the subject.
		stopFrameTicker: () => {}, contactEndedWithoutLift: () => {}, releaseHeldFontRef: () => {}, hidePenCursor: () => {},
		// The lasso lift's ring-alone hide (hideLassoCursor): not the subject.
		hidePenRing: () => {},
		hideEraserCursor: () => {}, endSpaceSnapshot: () => null, selectionDeleteKeys: { reset: () => {} }, erasePieces: new Set(),
		erased: [], eraseFrom: [], snapChip: null,
		// penUp's page resume after the gesture (a stranded pan easing back): not the subject.
		resumeStrandedPan: () => false,
	});
	// An ink down clears the rig's recording tail before it draws the head: not the subject.
	Object.assign((r.overlay as unknown as { tail: object }).tail, { clear: () => {} });
	const o = r.overlay as unknown as {
		lassoMove(s: object[]): void;
		lassoUp(): void;
		lassoDown(s: object, input: string): void;
		selectionContactAt(w: { x: number; y: number }, input: string): string | null;
		selectionTouchClaim(s: { x: number; y: number }): boolean | "pin";
		lassoActive: boolean;
		dragTotal: unknown;
		dragFrom: unknown;
		attachPress: unknown;
		pinPress: unknown;
		lassoPts: unknown[];
		mode: string;
	};
	const proto = InkOverlayPlugin.prototype as unknown as { penDown(s: object, ev: object): void; penUp(ev?: object): void; penRaw(s: object[], ev?: object): void };
	const select = (ids: string[]) => {
		r.selection.selectExactly(ids);
		r.redraw();
	};
	const at = (id: string) => {
		const s = r.anchors.strokesFor(path, inlineInk.strokes(path)).find((x) => x.id === id)!;
		return { x: s.points[0]!.x, y: s.points[0]!.y };
	};
	return { ...r, o, proto, select, at, wetDowns, path };
}

/**
 * The real router on a fake scroller, wired to the rig's overlay. `fingerInk` arms iPhone finger ink (or answers it per
 * call). `realPath` sends every move to the overlay's real penRaw and every lift to its real penUp, as Lifecycle wires
 * them, so an eraser contact erases on its moves and commits at its lift.
 */
function routerOn(r: ReturnType<typeof dragRig>, opts: { fingerInk?: boolean | (() => boolean); realPath?: boolean } = {}) {
	const win = {
		devicePixelRatio: 1,
		addEventListener: () => {},
		removeEventListener: () => {},
		setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms) as unknown as number,
		clearTimeout: (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
		requestAnimationFrame: () => 1,
		cancelAnimationFrame: () => {},
	};
	const el = Object.assign(fakeEl(), { scrollWidth: 800, clientWidth: 800, scrollHeight: 3600, clientHeight: 600, ownerDocument: { defaultView: win } });
	const rec = recorder();
	const downs: { x: number; y: number }[] = [], lifts: unknown[] = [], pinches: string[] = [];
	const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement, {
		...rec.cb,
		fingerInk: () => (typeof opts.fingerInk === "function" ? opts.fingerInk() : opts.fingerInk ?? false),
		penOff: () => false,
		claimTouch: (s: { x: number; y: number }) => r.o.selectionTouchClaim(s),
		onPenDown: (s: { x: number; y: number }, ev: object) => {
			downs.push({ x: s.x, y: s.y });
			r.proto.penDown.call(r.overlay, s, ev);
		},
		onPenRaw: (samples: object[], ev?: object) => {
			if (opts.realPath) r.proto.penRaw.call(r.overlay, samples, ev);
			else if (r.o.mode === "lasso") r.o.lassoMove(samples);
		},
		onPenUp: (ev?: { type?: string }) => {
			// A pointercancel, or no event (a pen landing takes the finger's contact): the real penUp, as Lifecycle wires it.
			if (opts.realPath || !ev || ev.type === "pointercancel") r.proto.penUp.call(r.overlay, ev);
			else if (r.o.mode === "lasso") {
				r.o.lassoUp();
				r.o.mode = "ink";
			}
		},
		onPinch: (phase: string) => void pinches.push(phase),
		onFingerInkCancelled: () => (r.overlay as unknown as { cancelFingerInkForPinch(): void }).cancelFingerInkForPinch(),
		onTapLift: (s: { x: number; y: number }, ev: object) => {
			const answer = (r.overlay as unknown as { tapReleasesSelection(s: object, ev?: object): unknown }).tapReleasesSelection(s, ev);
			lifts.push(answer);
			return answer;
		},
	} as never, () => 1);
	let t = 10;
	const prevented: string[] = [];
	type TouchOpts = { id?: number; width?: number; target?: object };
	const touch = (type: string, x: number, y: number, o: TouchOpts = {}) => {
		t += 16;
		const ev = penEvent(type, t, { pointerId: o.id ?? 31, pointerType: "touch", x, y, pressure: 0, buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1, isPrimary: (o.id ?? 31) === 31 }) as unknown as Record<string, unknown>;
		ev.preventDefault = () => void prevented.push(type);
		ev.stopPropagation = () => {};
		if (o.width !== undefined) ev.width = ev.height = o.width;
		if (o.target) ev.target = o.target;
		const h = el.handlers.get(type === "pointercancel" ? "pointercancel" : type) ?? (type === "pointercancel" ? el.handlers.get("pointerup") : undefined);
		if (!h) throw new Error(`missing handler ${type}`);
		h(ev as unknown as Event);
	};
	/** A real pen contact, pointer 41. */
	const pen = (type: string, x: number, y: number) => {
		t += 16;
		const ev = penEvent(type, t, { pointerId: 41, pointerType: "pen", x, y, pressure: 0.5, buttons: type === "pointerup" ? 0 : 1 }) as unknown as Record<string, unknown>;
		ev.preventDefault = () => {};
		ev.stopPropagation = () => {};
		const h = el.handlers.get(type);
		if (!h) throw new Error(`missing handler ${type}`);
		h(ev as unknown as Event);
	};
	return { router, el, touch, pen, downs, lifts, pinches, prevented };
}

/** A task checkbox under the finger, as Live Preview draws it: closest() finds it for the checkbox selector. */
const checkbox = { closest: (sel: string) => (sel.includes(".task-list-item-checkbox") ? checkbox : null) };

describe("a finger on the selection waits for the tap limit, then moves it", () => {
	it("past the tap limit the box moves by the whole delta from where the finger landed, and the page does not pan", () => {
		// Defect (1.5.0): a finger in a selected box pans the page; the box never moves.
		const r = dragRig("drag-box.md");
		r.select(["free"]);
		const before = r.at("free");
		const h = routerOn(r);
		try {
			h.touch("pointerdown", FREE.x, FREE.y);
			h.touch("pointermove", FREE.x + 3, FREE.y + 2);
			expect(h.downs, "inside the limit nothing is claimed").toEqual([]);
			expect(r.at("free"), "inside the limit the box stays").toEqual(before);
			h.touch("pointermove", FREE.x + TAP_MAX_MOVE_PX + 12, FREE.y + 6);
			expect(h.downs, "claimed past the limit, from where the finger landed").toEqual([FREE]);
			h.touch("pointermove", FREE.x + 40, FREE.y + 20);
			h.touch("pointerup", FREE.x + 40, FREE.y + 20);
			expect(r.at("free"), "the whole delta").toEqual({ x: before.x + 40, y: before.y + 20 });
			expect(h.el.scrollTop, "the page did not pan").toBe(0);
			expect(h.lifts, "a drag is never a tap").toEqual([]);
		} finally {
			h.router.dispose();
		}
	});

	it("a capture loss on an element under the finger, after the claim, does not end the drag: the box follows every move to the lift", () => {
		// A real touch is captured by the element it landed on; when that element loses the capture, the loss reaches the
		// scroller's listener with the element as its target. Only the scroller's own loss ends a finger's stroke.
		const r = dragRig("drag-loss.md");
		r.select(["free"]);
		const before = r.at("free");
		const h = routerOn(r);
		try {
			h.touch("pointerdown", FREE.x, FREE.y);
			h.touch("pointermove", FREE.x + TAP_MAX_MOVE_PX + 12, FREE.y + 6);
			expect(h.downs, "claimed past the limit").toEqual([FREE]);
			h.touch("lostpointercapture", FREE.x + TAP_MAX_MOVE_PX + 12, FREE.y + 6, { target: checkbox });
			expect(h.router.isStroking, "the element's loss leaves the stroke live").toBe(true);
			h.touch("pointermove", FREE.x + 40, FREE.y + 20);
			h.touch("pointermove", FREE.x + 80, FREE.y + 40);
			h.touch("pointerup", FREE.x + 80, FREE.y + 40);
			expect(r.at("free"), "the whole delta, every move after the loss").toEqual({ x: before.x + 80, y: before.y + 40 });
			expect(h.el.scrollTop, "the page did not pan").toBe(0);
			expect(h.lifts, "a drag is never a tap").toEqual([]);
		} finally {
			h.router.dispose();
		}
	});

	it("inside the tap limit a lift is today's tap: on a checkbox in an attached group's box it goes on to the checkbox, and the box stays", () => {
		const r = dragRig("drag-checkbox.md");
		r.select(G1);
		const before = r.at("c1");
		const h = routerOn(r);
		try {
			h.touch("pointerdown", IN_G1.x, IN_G1.y);
			h.touch("pointermove", IN_G1.x + 3, IN_G1.y + 3);
			h.touch("pointerup", IN_G1.x + 3, IN_G1.y + 3, { target: checkbox });
			expect(h.downs, "nothing claimed").toEqual([]);
			expect(h.lifts, "one tap, not taken: it goes on to the checkbox").toEqual([false]);
			expect(h.prevented, "nothing kept from the checkbox").toEqual([]);
			expect(r.at("c1"), "the box stays").toEqual(before);
			expect([...r.selection.strokeIds].sort(), "the group stays selected").toEqual(G1);
		} finally {
			h.router.dispose();
		}
	});

	it("CONTROL: the same tap in the gap with no checkbox is taken, as today: kept from the text, the box stays", () => {
		const r = dragRig("drag-gap.md");
		r.select(G1);
		const before = r.at("c1");
		const h = routerOn(r);
		try {
			h.touch("pointerdown", IN_G1.x, IN_G1.y);
			h.touch("pointerup", IN_G1.x, IN_G1.y);
			expect([h.downs, h.lifts], "[claims, taps]").toEqual([[], [true]]);
			expect(r.at("c1")).toEqual(before);
		} finally {
			h.router.dispose();
		}
	});

	it("iPhone with finger ink on: a drag in the box moves it and makes no ink", () => {
		// Defect (1.5.0): the finger-ink claim takes the finger at the down and inks over the selection.
		const r = dragRig("drag-iphone.md");
		r.select(["free"]);
		const before = r.at("free");
		const h = routerOn(r, { fingerInk: true });
		try {
			h.touch("pointerdown", FREE.x, FREE.y);
			expect(h.downs, "no claim at the down").toEqual([]);
			h.touch("pointermove", FREE.x + 30, FREE.y);
			h.touch("pointerup", FREE.x + 30, FREE.y);
			expect(r.wetDowns, "no ink").toEqual([]);
			expect(r.at("free"), "the box moved").toEqual({ x: before.x + 30, y: before.y });
		} finally {
			h.router.dispose();
		}
	});

	it("a finger dragging a corner handle resizes the selection", () => {
		const r = dragRig("drag-handle.md");
		r.select(["free"]);
		const b = (r.overlay as unknown as { selectionBounds(): { x: number; y: number; width: number; height: number } }).selectionBounds();
		const handle = (r.overlay as unknown as { transformHandleAt(w: object, input: string): unknown });
		// The bottom-right corner square: find it along the box's corner diagonal.
		let corner: { x: number; y: number } | null = null;
		for (let d = 0; d < 40 && !corner; d++) {
			const p = { x: b.x + b.width + d, y: b.y + b.height + d };
			if (handle.transformHandleAt(p, "touch") !== null) corner = p;
		}
		expect(corner, "a corner square").not.toBeNull();
		const width = () => {
			const s = r.anchors.strokesFor(r.path, inlineInk.strokes(r.path)).find((x) => x.id === "free")!;
			return s.points[s.points.length - 1]!.x - s.points[0]!.x;
		};
		const w0 = width();
		// A resize rides the drag's picture (beginLassoSnapshot); the rig's stub returns none, which makes the grab a plain
		// drag. The real snapshot here, with its own reach into the paint stubbed.
		const lassoProto = InkOverlayPlugin.prototype as unknown as Record<string, unknown>;
		Object.assign(r.overlay, { beginLassoSnapshot: lassoProto.beginLassoSnapshot, endSpaceSnapshot: lassoProto.endSpaceSnapshot, paintedStrokeCount: 0, repaintQueued: true, dropExtentBuild: () => {}, scheduleRepaint: () => {} });
		const h = routerOn(r);
		try {
			h.touch("pointerdown", corner!.x, corner!.y);
			h.touch("pointermove", corner!.x + 40, corner!.y + 40);
			h.touch("pointerup", corner!.x + 40, corner!.y + 40);
			expect(width(), "wider").toBeGreaterThan(w0 + 10);
		} finally {
			h.router.dispose();
		}
	});
});

describe("guards: what a finger on the selection must not do", () => {
	it("a finger outside the box is the page's: no claim, the selection does not move", () => {
		const r = dragRig("guard-outside.md");
		r.select(["free"]);
		const before = r.at("free");
		const h = routerOn(r);
		try {
			h.touch("pointerdown", 400, 500);
			h.touch("pointermove", 400, 450);
			h.touch("pointerup", 400, 450);
			expect(h.downs).toEqual([]);
			expect(r.at("free")).toEqual(before);
		} finally {
			h.router.dispose();
		}
	});

	it("iPhone with finger ink on: a finger outside the box inks, claimed at the down as today", () => {
		const r = dragRig("guard-iphone-outside.md");
		r.select(["free"]);
		const h = routerOn(r, { fingerInk: true });
		try {
			h.touch("pointerdown", 400, 500);
			expect(h.downs, "claimed at the down").toEqual([{ x: 400, y: 500 }]);
			expect(r.o.mode, "an ink contact, not the selection's").not.toBe("lasso");
		} finally {
			h.router.dispose();
		}
	});

	it("a second finger after the claim is a pinch: the box goes back where it started", () => {
		const r = dragRig("guard-pinch-after.md");
		r.select(["free"]);
		const before = r.at("free");
		const h = routerOn(r);
		try {
			h.touch("pointerdown", FREE.x, FREE.y);
			h.touch("pointermove", FREE.x + 30, FREE.y);
			expect(r.at("free").x, "moving").toBe(before.x + 30);
			h.touch("pointerdown", 400, 400, { id: 32 });
			expect(r.at("free"), "back where it started").toEqual(before);
			// The router starts the pinch on the first move that spreads the pair (pinchEngaged), not at the second down.
			h.touch("pointermove", 460, 460, { id: 32 });
			expect(h.pinches, "a pinch").toContain("start");
			expect(r.at("free"), "still where it started").toEqual(before);
		} finally {
			h.router.dispose();
		}
	});

	it("a second finger before the tap limit is a pinch: nothing is claimed and the box stays", () => {
		const r = dragRig("guard-pinch-before.md");
		r.select(["free"]);
		const before = r.at("free");
		const h = routerOn(r);
		try {
			h.touch("pointerdown", FREE.x, FREE.y);
			h.touch("pointerdown", 400, 400, { id: 32 });
			h.touch("pointermove", FREE.x + 30, FREE.y);
			expect(h.downs).toEqual([]);
			expect(h.pinches).toContain("start");
			expect(r.at("free")).toEqual(before);
		} finally {
			h.router.dispose();
		}
	});

	it("the palm gate comes first: a finger it blocks on the box moves nothing", () => {
		const r = dragRig("guard-palm.md");
		r.select(["free"]);
		const before = r.at("free");
		const h = routerOn(r);
		try {
			(h.router as unknown as { anyGateBlocksNewTouch: () => boolean }).anyGateBlocksNewTouch = () => true;
			h.touch("pointerdown", FREE.x, FREE.y);
			h.touch("pointermove", FREE.x + 30, FREE.y);
			h.touch("pointerup", FREE.x + 30, FREE.y);
			expect(h.downs).toEqual([]);
			expect(r.at("free")).toEqual(before);
		} finally {
			h.router.dispose();
		}
	});

	it("a palm-sized contact on the box is not the selection's: it moves nothing", () => {
		const r = dragRig("guard-size.md");
		r.select(["free"]);
		const before = r.at("free");
		const h = routerOn(r);
		try {
			h.touch("pointerdown", FREE.x, FREE.y, { width: 80 });
			h.touch("pointermove", FREE.x + 30, FREE.y, { width: 80 });
			h.touch("pointerup", FREE.x + 30, FREE.y, { width: 80 });
			expect(h.downs).toEqual([]);
			expect(r.at("free")).toEqual(before);
		} finally {
			h.router.dispose();
		}
	});

	it("CONTROL: a fingertip-sized contact on the box is the selection's", () => {
		const r = dragRig("guard-size-small.md");
		r.select(["free"]);
		const h = routerOn(r);
		try {
			h.touch("pointerdown", FREE.x, FREE.y, { width: 20 });
			h.touch("pointermove", FREE.x + 30, FREE.y, { width: 20 });
			expect(h.downs).toEqual([FREE]);
		} finally {
			h.router.dispose();
		}
	});

	it("a pointercancel mid drag puts the box back where it started and records no step", () => {
		const r = dragRig("guard-cancel.md");
		r.select(["free"]);
		const before = r.at("free");
		const h = routerOn(r);
		try {
			h.touch("pointerdown", FREE.x, FREE.y);
			h.touch("pointermove", FREE.x + 30, FREE.y + 10);
			expect(r.at("free"), "moving").toEqual({ x: before.x + 30, y: before.y + 10 });
			const sent = r.sent.length;
			h.touch("pointercancel", FREE.x + 30, FREE.y + 10);
			expect(r.at("free"), "back").toEqual(before);
			expect(r.sent.length, "no history step").toBe(sent);
			expect(r.o.mode).toBe("ink");
		} finally {
			h.router.dispose();
		}
	});
});

describe("a pen landing while a finger holds the selection is a cancel", () => {
	const PEN_AWAY = { x: 400, y: 500 };
	const record = (r: ReturnType<typeof dragRig>) => JSON.stringify(inlineInk.attachments(r.path));
	const settle = async () => {
		for (let i = 0; i < 20; i++) await Promise.resolve();
	};

	it("a finger box drag, then the pen lands: the box goes back where it started", () => {
		const r = dragRig("pen-lands-box.md");
		r.select(["free"]);
		const before = r.at("free");
		const h = routerOn(r);
		try {
			h.touch("pointerdown", FREE.x, FREE.y);
			h.touch("pointermove", FREE.x + 30, FREE.y + 10);
			expect(r.at("free"), "moving").toEqual({ x: before.x + 30, y: before.y + 10 });
			h.pen("pointerdown", PEN_AWAY.x, PEN_AWAY.y);
			expect(r.at("free"), "back").toEqual(before);
		} finally {
			h.router.dispose();
		}
	});

	it("a finger on a pin, past the pad, then the pen lands: the hook and the saved record stay", async () => {
		const r = dragRig("pen-lands-pin.md");
		r.select(G1);
		const pin = attachPinsOf(r.overlay as never, inlineInk.attachments(r.path), inlineInk.strokes(r.path), inlineInk.generation(r.path))[0]!;
		const saved = record(r);
		const h = routerOn(r);
		try {
			h.touch("pointerdown", pin.at.x, pin.at.y - 13);
			h.touch("pointermove", pin.at.x + 40, pin.at.y + 30);
			h.touch("pointermove", pin.at.x + 80, pin.at.y + 120);
			expect((r.o.pinPress as { moved?: boolean } | null)?.moved, "the finger works the pin, past the pad").toBe(true);
			h.pen("pointerdown", PEN_AWAY.x, PEN_AWAY.y);
			expect(r.o.pinPress, "no pin press left").toBeNull();
			// A pin's drop writes after a measure and a microtask: read the record once it could have written.
			await settle();
			expect(record(r), "the hook and the saved record stay").toBe(saved);
		} finally {
			h.router.dispose();
		}
	});

	it("CONTROL: the same finger pin drag lifted with a pointerup re-hooks, read after a settle", async () => {
		const r = dragRig("pin-lift-settle.md");
		r.select(G1);
		const pin = attachPinsOf(r.overlay as never, inlineInk.attachments(r.path), inlineInk.strokes(r.path), inlineInk.generation(r.path))[0]!;
		const saved = record(r);
		const h = routerOn(r);
		try {
			h.touch("pointerdown", pin.at.x, pin.at.y - 13);
			h.touch("pointermove", pin.at.x + 40, pin.at.y + 30);
			h.touch("pointermove", pin.at.x + 80, pin.at.y + 120);
			h.touch("pointerup", pin.at.x + 80, pin.at.y + 120);
			await settle();
			expect(record(r), "a lifted drop re-hooks").not.toBe(saved);
		} finally {
			h.router.dispose();
		}
	});

	it("a 64 px finger drags a pin and lifts: claimed once, the saved record re-hooks, read after a settle", async () => {
		const r = dragRig("pin-lift-wide.md");
		r.select(G1);
		const pin = attachPinsOf(r.overlay as never, inlineInk.attachments(r.path), inlineInk.strokes(r.path), inlineInk.generation(r.path))[0]!;
		const saved = record(r);
		const h = routerOn(r);
		const wide = { width: 64 };
		try {
			h.touch("pointerdown", pin.at.x, pin.at.y - 13, wide);
			h.touch("pointermove", pin.at.x + 40, pin.at.y + 30, wide);
			h.touch("pointermove", pin.at.x + 80, pin.at.y + 120, wide);
			h.touch("pointerup", pin.at.x + 80, pin.at.y + 120, wide);
			expect(h.downs.length, "the pin claimed the finger once").toBe(1);
			await settle();
			expect(record(r), "a lifted drop re-hooks").not.toBe(saved);
		} finally {
			h.router.dispose();
		}
	});

	it("a 64 px finger on a pin grows to 84 px in the wait, then drags and lifts: no pen-down, the hook and the saved record stay", async () => {
		const r = dragRig("pin-grow-wait.md");
		r.select(G1);
		const pin = attachPinsOf(r.overlay as never, inlineInk.attachments(r.path), inlineInk.strokes(r.path), inlineInk.generation(r.path))[0]!;
		const saved = record(r);
		const h = routerOn(r);
		try {
			h.touch("pointerdown", pin.at.x, pin.at.y - 13, { width: 64 });
			h.touch("pointermove", pin.at.x, pin.at.y - 11, { width: 84 });
			h.touch("pointermove", pin.at.x + 40, pin.at.y + 30, { width: 84 });
			h.touch("pointermove", pin.at.x + 80, pin.at.y + 120, { width: 84 });
			h.touch("pointerup", pin.at.x + 80, pin.at.y + 120, { width: 84 });
			expect(h.downs, "no pen-down reached the overlay").toEqual([]);
			await settle();
			expect(record(r), "the hook and the saved record stay").toBe(saved);
		} finally {
			h.router.dispose();
		}
	});

	it("the button's grab pad is the tap limit: a finger on the Attach button past the limit lets it go, so a pen landing then attaches nothing", async () => {
		// The press pad and the router's tap limit are one distance: a finger is claimed on the button only once it is past
		// the limit, so it is already past the pad and the press is let go. A pad wider than the limit would hold the press.
		expect(SELECTION_GRAB_PAD, "the pad is the tap limit").toBe(TAP_MAX_MOVE_PX);
		const r = dragRig("button-past-limit.md");
		r.select(G1);
		const b = attachButtonPoint((r.overlay as unknown as { selectionBounds(): Bounds }).selectionBounds()!, 1, 1);
		const saved = record(r);
		const h = routerOn(r);
		try {
			h.touch("pointerdown", b.x, b.y);
			h.touch("pointermove", b.x + TAP_MAX_MOVE_PX + 4, b.y);
			expect(h.downs, "claimed past the limit").toEqual([b]);
			expect((r.o.attachPress as { cancelled?: boolean } | null)?.cancelled, "the press is let go").toBe(true);
			h.pen("pointerdown", PEN_AWAY.x, PEN_AWAY.y);
			h.pen("pointerup", PEN_AWAY.x, PEN_AWAY.y);
			h.touch("pointerup", b.x + TAP_MAX_MOVE_PX + 4, b.y);
			await settle();
			expect(record(r), "the attach list and the saved record stay").toBe(saved);
		} finally {
			h.router.dispose();
		}
	});

	it("a finger down on the Attach button, then the pen lands, then the finger lifts: the attach list stays", () => {
		const r = dragRig("pen-lands-button.md");
		r.select(G1);
		const b = attachButtonPoint((r.overlay as unknown as { selectionBounds(): Bounds }).selectionBounds()!, 1, 1);
		const saved = record(r);
		const h = routerOn(r);
		try {
			h.touch("pointerdown", b.x, b.y);
			h.pen("pointerdown", PEN_AWAY.x, PEN_AWAY.y);
			h.pen("pointerup", PEN_AWAY.x, PEN_AWAY.y);
			h.touch("pointerup", b.x, b.y);
			expect(record(r), "the attach list and the saved record stay").toBe(saved);
		} finally {
			h.router.dispose();
		}
	});

	it("a finger waiting on the box, then the pen lands outside it and stays down, then the finger passes the limit: the pen keeps its stroke", () => {
		// A palm on the box while the pen writes beside it. Defect (B at ada8e3d7): the finger is claimed past the limit,
		// takes the contact from the live pen and inks.
		const r = dragRig("wait-pen-lands.md");
		r.select(["free"]);
		const h = routerOn(r);
		const active = () => (h.router as unknown as { activePenId: number | null }).activePenId;
		try {
			h.touch("pointerdown", FREE.x, FREE.y);
			h.pen("pointerdown", PEN_AWAY.x, PEN_AWAY.y);
			expect(h.downs, "the pen's down").toEqual([PEN_AWAY]);
			const inked = r.wetDowns.length;
			h.touch("pointermove", FREE.x + 30, FREE.y);
			h.touch("pointermove", FREE.x + 60, FREE.y);
			expect(h.downs, "nothing claimed for the finger").toEqual([PEN_AWAY]);
			expect(active(), "the pen keeps its contact").toBe(41);
			expect(r.wetDowns.length, "no finger ink").toBe(inked);
		} finally {
			h.router.dispose();
		}
	});

	it("a finger waiting on the box, then the pen lands inside the box and stays down, then the finger passes the limit: the pen's drag goes on and the box ends where the pen puts it", () => {
		// The pen on the selection keeps it, so the claim test alone still says yes for the finger: only the live pen stops it.
		const PEN_IN = { x: 140, y: 262 };
		const r = dragRig("wait-pen-lands-inside.md");
		r.select(["free"]);
		const before = r.at("free");
		const h = routerOn(r);
		const active = () => (h.router as unknown as { activePenId: number | null }).activePenId;
		try {
			h.touch("pointerdown", FREE.x, FREE.y);
			h.pen("pointerdown", PEN_IN.x, PEN_IN.y);
			expect(h.downs, "the pen's down").toEqual([PEN_IN]);
			expect(r.o.selectionContactAt(r.camera.screenToWorld(FREE.x, FREE.y), "touch"), "the finger is still on the selection").not.toBeNull();
			h.touch("pointermove", FREE.x + 30, FREE.y);
			h.touch("pointermove", FREE.x + 60, FREE.y);
			expect(h.downs, "nothing claimed for the finger").toEqual([PEN_IN]);
			expect(active(), "the pen keeps its contact").toBe(41);
			h.pen("pointermove", PEN_IN.x + 20, PEN_IN.y + 15);
			h.pen("pointerup", PEN_IN.x + 20, PEN_IN.y + 15);
			h.touch("pointerup", FREE.x + 60, FREE.y);
			expect(r.wetDowns, "no ink").toEqual([]);
			expect(r.at("free"), "the box ends where the pen puts it").toEqual({ x: before.x + 20, y: before.y + 15 });
		} finally {
			h.router.dispose();
		}
	});

	it("the selection clears while a finger waits on it, then the finger passes the limit: no ink, no claim", () => {
		const r = dragRig("wait-selection-clears.md");
		r.select(["free"]);
		const h = routerOn(r);
		try {
			h.touch("pointerdown", FREE.x, FREE.y);
			r.selection.clear();
			r.redraw();
			h.touch("pointermove", FREE.x + 30, FREE.y);
			h.touch("pointermove", FREE.x + 60, FREE.y);
			h.touch("pointerup", FREE.x + 60, FREE.y);
			expect(h.downs, "nothing claimed").toEqual([]);
			expect(r.wetDowns, "no ink").toEqual([]);
			expect(r.o.mode, "no lasso contact").not.toBe("lasso");
		} finally {
			h.router.dispose();
		}
	});
});

describe("with the toolbar lasso on, a finger box drag taken, not lifted, goes back", () => {
	// Picking the toolbar lasso to make a selection leaves it on, so this is the usual case on a tablet.
	const PEN_AWAY = { x: 400, y: 500 };
	const lassoOn = <T>(fn: () => T): T => {
		setTipMode("lasso");
		try {
			return fn();
		} finally {
			setTipMode("nib");
		}
	};

	it("CONTROL: with the toolbar lasso on, a finger past the limit moves the box", () =>
		lassoOn(() => {
			const r = dragRig("lasso-tip-control.md");
			r.select(["free"]);
			const before = r.at("free");
			const h = routerOn(r);
			try {
				h.touch("pointerdown", FREE.x, FREE.y);
				h.touch("pointermove", FREE.x + 30, FREE.y + 10);
				expect(h.downs, "claimed past the limit").toEqual([FREE]);
				expect(r.at("free"), "moving").toEqual({ x: before.x + 30, y: before.y + 10 });
			} finally {
				h.router.dispose();
			}
		}));

	it("a pointercancel mid finger drag puts the box back and records no step", () =>
		lassoOn(() => {
			const r = dragRig("lasso-tip-cancel.md");
			r.select(["free"]);
			const before = r.at("free");
			const h = routerOn(r);
			try {
				h.touch("pointerdown", FREE.x, FREE.y);
				h.touch("pointermove", FREE.x + 30, FREE.y + 10);
				expect(r.at("free"), "moving").toEqual({ x: before.x + 30, y: before.y + 10 });
				const sent = r.sent.length;
				h.touch("pointercancel", FREE.x + 30, FREE.y + 10);
				expect(r.at("free"), "back").toEqual(before);
				expect(r.sent.length, "no history step").toBe(sent);
			} finally {
				h.router.dispose();
			}
		}));

	it("a pen landing mid finger drag puts the box back", () =>
		lassoOn(() => {
			const r = dragRig("lasso-tip-pen.md");
			r.select(["free"]);
			const before = r.at("free");
			const h = routerOn(r);
			try {
				h.touch("pointerdown", FREE.x, FREE.y);
				h.touch("pointermove", FREE.x + 30, FREE.y + 10);
				expect(r.at("free"), "moving").toEqual({ x: before.x + 30, y: before.y + 10 });
				h.pen("pointerdown", PEN_AWAY.x, PEN_AWAY.y);
				expect(r.at("free"), "back").toEqual(before);
			} finally {
				h.router.dispose();
			}
		}));

	// The pen's own box drag is not the finger's: a pointercancel or a window blur (no event) ends it where the pen put it.
	for (const end of ["pointercancel", "blur"] as const) {
		it(`a pen box drag ended by ${end === "blur" ? "a window blur (no event)" : "a pointercancel"}: the box stays where the pen put it and the move is committed`, () =>
			lassoOn(() => {
				const r = dragRig(`lasso-tip-pen-drag-${end}.md`);
				r.select(["free"]);
				const before = r.at("free");
				const h = routerOn(r);
				try {
					h.pen("pointerdown", FREE.x, FREE.y);
					expect(r.o.mode, "premise: the pen's contact is the lasso's").toBe("lasso");
					h.pen("pointermove", FREE.x + 30, FREE.y + 10);
					expect(r.at("free"), "moving").toEqual({ x: before.x + 30, y: before.y + 10 });
					const sent = r.sent.length;
					// A blur reaches the overlay as penUp with no event (the router's onPenUp(), wired here as Lifecycle wires it).
					if (end === "pointercancel") h.pen("pointercancel", FREE.x + 30, FREE.y + 10);
					else r.proto.penUp.call(r.overlay);
					expect(r.at("free"), "the box stays where the pen put it").toEqual({ x: before.x + 30, y: before.y + 10 });
					expect(r.sent.length, "the move is committed as a step").toBeGreaterThan(sent);
				} finally {
					h.router.dispose();
				}
			}));
	}
});

describe("one hit test: the claim and the contact agree", () => {
	it("across the box, its pad, the handles and the button, the claim says yes exactly where the lasso contact takes no loop", () => {
		const r = dragRig("one-test.md");
		const wrong: string[] = [];
		for (let y = 200; y <= 340; y += 4) {
			for (let x = -30; x <= 210; x += 4) {
				r.select(["free"]);
				const claim = r.o.selectionContactAt(r.camera.screenToWorld(x, y), "touch") !== null;
				r.o.lassoDown({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 }, "touch");
				const contact = !r.o.lassoActive;
				if (claim !== contact) wrong.push(`${x},${y} claim ${claim} contact ${contact}`);
				Object.assign(r.o, { lassoActive: false, lassoPts: [], dragTotal: null, dragFrom: null, attachPress: null, pinPress: null, dragBox: null });
			}
		}
		expect(wrong).toEqual([]);
	});

	it("CONTROL: the grid reaches both answers", () => {
		const r = dragRig("one-test-control.md");
		r.select(["free"]);
		const at = (x: number, y: number) => r.o.selectionContactAt(r.camera.screenToWorld(x, y), "touch");
		expect([at(FREE.x, FREE.y), at(400, 500)]).toEqual(["box", null]);
	});
});

/**
 * P157-1: a palm on the selection. A touch that lands on the selection while the palm gate is cold is held, not
 * claimed; past the tap limit the selection claims it. The gate a new touch meets was not asked again at the claim, so
 * on Apple (where the contact size reads 0 and the size rule is off) a hand resting on the box when the Pencil comes
 * near could still slide the box. At the claim the touch now meets that gate; blocked, it is swallowed to its lift. Same
 * gate, same numbers: 250 ms after a lift, 300 ms after a hover, parole.
 */
describe("P157-1: the palm gate is asked again at the selection's claim", () => {
	const PEN_NEAR = { x: 400, y: 500 };
	const APPLE = { userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)", platform: "iPad", maxTouchPoints: 5 };
	const OTHER = { userAgent: "Mozilla/5.0 (Windows NT 10.0)", platform: "Win32", maxTouchPoints: 10 };
	const onPlatform = (nav: object, body: () => void) => {
		vi.stubGlobal("navigator", nav);
		try {
			body();
		} finally {
			vi.unstubAllGlobals();
		}
	};
	/** A Pencil hovering: a pen move with no button and no pressure. */
	const hover = (h: ReturnType<typeof routerOn>, x: number, y: number) => {
		const ev = penEvent("pointermove", performance.now(), { pointerId: 41, pointerType: "pen", x, y, pressure: 0, buttons: 0 }) as unknown as Record<string, unknown>;
		ev.preventDefault = () => {};
		ev.stopPropagation = () => {};
		h.el.handlers.get("pointermove")!(ev as unknown as Event);
	};
	const swallowed = (h: ReturnType<typeof routerOn>, id = 31) => (h.router as unknown as { swallowedTouches: Set<number> }).swallowedTouches.has(id);
	const gateBlocks = (h: ReturnType<typeof routerOn>) => (h.router as unknown as { anyGateBlocksNewTouch(n: number): boolean }).anyGateBlocksNewTouch(performance.now());

	it("Apple: a touch held on the box with the gate cold, the Pencil comes near, the touch moves 20 px: the box stays, the touch is swallowed", () =>
		onPlatform(APPLE, () => {
			const r = dragRig("p157-red.md");
			r.select(["free"]);
			const before = r.at("free");
			const h = routerOn(r);
			try {
				expect(gateBlocks(h), "precondition: the gate is cold at the down").toBe(false);
				h.touch("pointerdown", FREE.x, FREE.y);
				hover(h, PEN_NEAR.x, PEN_NEAR.y);
				expect(gateBlocks(h), "precondition: the hover warmed the gate").toBe(true);
				h.touch("pointermove", FREE.x + 20, FREE.y);
				h.touch("pointermove", FREE.x + 40, FREE.y);
				expect(h.downs, "the selection claimed the palm").toEqual([]);
				expect(r.at("free"), "the palm slid the box").toEqual(before);
				expect(swallowed(h), "the touch is swallowed to its lift").toBe(true);
				h.touch("pointerup", FREE.x + 40, FREE.y);
				expect(r.at("free"), "after the lift").toEqual(before);
				expect(swallowed(h), "the lift lets it go").toBe(false);
			} finally {
				h.router.dispose();
			}
		}));

	it("PIN, Apple: with the gate cold a finger drag still moves the box", () =>
		onPlatform(APPLE, () => {
			const r = dragRig("p157-pin-drag.md");
			r.select(["free"]);
			const before = r.at("free");
			const h = routerOn(r);
			try {
				h.touch("pointerdown", FREE.x, FREE.y);
				h.touch("pointermove", FREE.x + 30, FREE.y + 10);
				expect(h.downs).toEqual([FREE]);
				expect(r.at("free")).toEqual({ x: before.x + 30, y: before.y + 10 });
			} finally {
				h.router.dispose();
			}
		}));

	it("PIN, Apple: a pen landing on a claimed finger drag puts the box back", () =>
		onPlatform(APPLE, () => {
			const r = dragRig("p157-pin-pen.md");
			r.select(["free"]);
			const before = r.at("free");
			const h = routerOn(r);
			try {
				h.touch("pointerdown", FREE.x, FREE.y);
				h.touch("pointermove", FREE.x + 30, FREE.y + 10);
				expect(r.at("free"), "moving").toEqual({ x: before.x + 30, y: before.y + 10 });
				h.pen("pointerdown", PEN_NEAR.x, PEN_NEAR.y);
				expect(r.at("free"), "back").toEqual(before);
			} finally {
				h.router.dispose();
			}
		}));

	it("PIN, off Apple: a wide contact on the box is still refused", () =>
		onPlatform(OTHER, () => {
			const r = dragRig("p157-pin-wide.md");
			r.select(["free"]);
			const before = r.at("free");
			const h = routerOn(r);
			try {
				h.touch("pointerdown", FREE.x, FREE.y, { width: 80 });
				h.touch("pointermove", FREE.x + 30, FREE.y, { width: 80 });
				h.touch("pointerup", FREE.x + 30, FREE.y, { width: 80 });
				expect(h.downs).toEqual([]);
				expect(r.at("free")).toEqual(before);
			} finally {
				h.router.dispose();
			}
		}));
});

/**
 * ERASER-FINGER (cases BR-1 to BR-5): a finger never erases, whatever tool is lit.
 * The selection's claim reads no tool, so with the eraser lit it still hands a finger to the surface's pen-down; there
 * the selection test was "!eraser &&", so the finger fell through to the erase branch: it cleared the selection and
 * rubbed out what it crossed. With the eraser lit a finger the selection claims now does what it does with the nib: it
 * moves the box, works a pin. The eraser stays lit.
 *
 * eraserRig: dragRig with the real stroke index the eraser asks (eraseAt runs for real) and penUp's reach past the
 * gesture stood down, as AttachPin's penPath does. routerOn's realPath: every move goes to the real penRaw and every lift
 * to the real penUp, as Lifecycle wires them, so a finger in the erase branch erases on its moves and commits at its lift.
 */
describe("ERASER-FINGER: with the eraser lit a finger on the selection moves it and never erases", () => {
	/** g1's ring line, shown (AttachFingerSelect's ON_G1_LINE). */
	const ON_G1_LINE = { x: 96, y: 82 };
	const settle = async () => {
		for (let i = 0; i < 20; i++) await Promise.resolve();
	};
	const record = (r: ReturnType<typeof dragRig>) => JSON.stringify(inlineInk.attachments(r.path));
	const ids = (r: ReturnType<typeof dragRig>) => inlineInk.strokes(r.path).map((s) => s.id).sort();
	const ops = (spec: TransactionSpec): InkOp[] => [spec.effects ?? []].flat().map((e) => (e as { value: InkOp }).value);
	/** The ink history steps sent, leaving out the text mark's effects (AttachPin's). */
	const steps = (sent: TransactionSpec[]) => sent.filter((spec) => ops(spec).some((op) => typeof (op as { type?: unknown } | null)?.type === "string"));
	const withTip = async (tip: "eraser" | "nib", fn: () => void | Promise<void>): Promise<void> => {
		setTipMode(tip);
		try {
			await fn();
		} finally {
			setTipMode("nib");
		}
	};
	const eraserRig = (path: string, opts: RigOpts = {}) => {
		const r = dragRig(path, opts);
		const index = new StrokeIndex();
		Object.assign(r.overlay, {
			strokeIndex: index, indexDirty: true, currentIndexes: () => [index],
			noteZoomControls: null, hideLassoCursor: () => {}, retryCanvasOffReset: () => {}, replayDeferredResize: () => {},
			scheduleViewportStyleRefresh: () => {}, updateExtent: () => {}, bandSyncDeferred: false, snapPreview: null,
			viewportStyleDirty: false, leftReserveHeld: 0,
		});
		return r;
	};
	/** A free stroke added to the note, as a paste or a pen adds one. */
	const add = (r: ReturnType<typeof dragRig>, ...strokes: ReturnType<typeof strokeOf>[]) => {
		const n = inlineInk.strokes(r.path).length;
		inlineInk.applyAddLive(r.path, strokes, strokes.map((_, i) => n + i));
	};
	/** The finger's moves from (x0, y0) to (x1, y1), `n` evenly spaced: dense, so an eraser on this path meets what it crosses. */
	const drag = (h: ReturnType<typeof routerOn>, x0: number, y0: number, x1: number, y1: number, n = 16) => {
		for (let i = 1; i <= n; i++) h.touch("pointermove", x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n);
	};

	// C1 (red first) and C3, its nib control (pin): the design's one-move repair, a finger on an unselected held pin.
	for (const tip of ["eraser", "nib"] as const) {
		const cell = tip === "eraser" ? "C1" : "C3 (PIN, nib control)";
		it(`${cell}: ${tip} lit, a held group's pin, nothing selected: the finger drags the pin across a free line; the line is kept, the pin re-hooks, the ${tip} stays lit`, () =>
			withTip(tip, async () => {
				const r = eraserRig(`eraser-${tip}-pin.md`, { held: ["g1"] });
				r.redraw();
				const pin = attachPinsOf(r.overlay as never, inlineInk.attachments(r.path), inlineInk.strokes(r.path), inlineInk.generation(r.path))[0]!;
				const land = { x: pin.at.x, y: pin.at.y - 13 }, end = { x: pin.at.x + 80, y: pin.at.y + 120 };
				// S: a free line across the finger's path, half way along it.
				add(r, line("S", land.x + 10, land.y + (end.y - land.y) / 2, 110));
				const sAt = r.at("S"), saved = record(r);
				expect(r.selected(), "premise: nothing selected").toEqual([]);
				const h = routerOn(r, { realPath: true });
				try {
					h.touch("pointerdown", land.x, land.y);
					drag(h, land.x, land.y, end.x, end.y);
					expect(h.downs, "premise: the pin claimed the finger past the tap limit, from where it landed").toEqual([land]);
					expect(ids(r), `${cell}: S kept (a finger never erases)`).toContain("S");
					expect(r.at("S"), `${cell}: S where it was`).toEqual(sAt);
					expect((r.o.pinPress as { moved?: boolean } | null)?.moved, `${cell}: the finger works the pin, past the pad`).toBe(true);
					h.touch("pointerup", end.x, end.y);
					await settle();
					expect(record(r), `${cell}: the lifted drop re-hooks`).not.toBe(saved);
					expect(ids(r), `${cell}: S kept after the lift`).toContain("S");
					expect(tipMode(), `${cell}: the ${tip} stays lit`).toBe(tip);
				} finally {
					h.router.dispose();
				}
			}));
	}

	it("C2: two strokes pasted and selected with the eraser lit: a finger drag keeps both and moves both by its travel", () =>
		withTip("eraser", () => {
			// pasteInkHere's end state (InkOverlayClipboard: the strokes added, then selected exactly). The paste itself reads
			// the clipboard and the editor's layout, too heavy for this rig: the end state is set by hand.
			const r = eraserRig("eraser-c2.md");
			add(r, line("p1", 300, 480, 120), line("p2", 300, 500, 120));
			r.select(["p1", "p2"]);
			const b1 = r.at("p1"), b2 = r.at("p2");
			const h = routerOn(r, { realPath: true });
			try {
				h.touch("pointerdown", 350, 480);
				drag(h, 350, 480, 390, 500);
				expect(h.downs, "premise: claimed past the tap limit, from where the finger landed").toEqual([{ x: 350, y: 480 }]);
				expect(ids(r), "C2: both pasted strokes kept").toEqual(expect.arrayContaining(["p1", "p2"]));
				expect([r.at("p1"), r.at("p2")], "C2: both moved by the finger's travel").toEqual([{ x: b1.x + 40, y: b1.y + 20 }, { x: b2.x + 40, y: b2.y + 20 }]);
				h.touch("pointerup", 390, 500);
				expect(ids(r), "C2: both kept after the lift").toEqual(expect.arrayContaining(["p1", "p2"]));
				expect(r.selected(), "C2: the selection stays").toEqual(["p1", "p2"]);
				expect(tipMode(), "C2: the eraser stays lit").toBe("eraser");
			} finally {
				h.router.dispose();
			}
		}));

	it("C5 (BR-3): eraser lit, a finger tap on attached ink selects its group; the next finger drag in the box keeps every stroke and moves the group", () =>
		withTip("eraser", () => {
			const r = eraserRig("eraser-c5.md");
			const all = ids(r), c1 = r.at("c1"), c2 = r.at("c2");
			const h = routerOn(r, { realPath: true });
			try {
				h.touch("pointerdown", ON_G1_LINE.x, ON_G1_LINE.y);
				h.touch("pointerup", ON_G1_LINE.x, ON_G1_LINE.y);
				expect(r.selected(), "premise: the tap on the ring's line selected g1 with the eraser lit").toEqual(G1);
				h.touch("pointerdown", IN_G1.x, IN_G1.y);
				drag(h, IN_G1.x, IN_G1.y, IN_G1.x + 40, IN_G1.y + 20);
				expect(h.downs, "premise: the drag was claimed past the tap limit").toEqual([IN_G1]);
				expect(ids(r), "C5: every stroke kept").toEqual(all);
				expect([r.at("c1"), r.at("c2")], "C5: g1 moved by the finger's travel").toEqual([{ x: c1.x + 40, y: c1.y + 20 }, { x: c2.x + 40, y: c2.y + 20 }]);
				h.touch("pointerup", IN_G1.x + 40, IN_G1.y + 20);
				expect(ids(r), "C5: every stroke kept after the lift").toEqual(all);
				expect(tipMode(), "C5: the eraser stays lit").toBe("eraser");
			} finally {
				h.router.dispose();
			}
		}));

	it("BR-4 (PIN): eraser lit, a pen lands mid finger drag on T's starting place: the box goes back first, the pen erases T there, one step whose undo puts T back", () =>
		withTip("eraser", () => {
			const r = eraserRig("eraser-br4.md");
			r.select(["free"]);
			const before = r.at("free"), sent = r.sent.length;
			const h = routerOn(r, { realPath: true });
			try {
				h.touch("pointerdown", FREE.x, FREE.y);
				// 30 down as well as across: a put-back that ran after the pen's hit test would leave T 30 px under the pen.
				drag(h, FREE.x, FREE.y, FREE.x + 30, FREE.y + 30, 8);
				expect(ids(r), "premise: the finger erased nothing").toContain("free");
				expect(r.at("free"), "premise: the finger moved the box").toEqual({ x: before.x + 30, y: before.y + 30 });
				h.pen("pointerdown", FREE.x, FREE.y);
				h.pen("pointerup", FREE.x, FREE.y);
				expect(ids(r), "BR-4: the pen erased T at its starting place").not.toContain("free");
				expect(r.selected(), "BR-4: the selection is gone").toEqual([]);
				const step = steps(r.sent.slice(sent));
				expect(step.map((s) => ops(s).map((op) => op.type)), "BR-4: one step, the pen's erase; the finger's drag recorded none").toEqual([["replace"]]);
				(r.overlay as unknown as { applyInkOp(op: InkOp, docChanged?: boolean): void }).applyInkOp(invertInkOp(ops(step[0]!)[0]!));
				expect(r.at("free"), "BR-4: its undo puts T back at its starting place").toEqual(before);
			} finally {
				h.router.dispose();
			}
		}));

	it("PIN: eraser lit, a pointercancel mid finger drag puts the box back and records no step", () =>
		withTip("eraser", () => {
			const r = eraserRig("eraser-cancel.md");
			r.select(["free"]);
			const before = r.at("free");
			const h = routerOn(r, { realPath: true });
			try {
				h.touch("pointerdown", FREE.x, FREE.y);
				drag(h, FREE.x, FREE.y, FREE.x + 30, FREE.y + 10, 8);
				expect(ids(r), "premise: the finger erased nothing").toContain("free");
				expect(r.at("free"), "moving").toEqual({ x: before.x + 30, y: before.y + 10 });
				const sent = r.sent.length;
				h.touch("pointercancel", FREE.x + 30, FREE.y + 10);
				expect(r.at("free"), "back").toEqual(before);
				expect(r.sent.length, "no history step").toBe(sent);
			} finally {
				h.router.dispose();
			}
		}));

	it("PIN: eraser lit, a finger off the selection with finger ink wired to its real rule on an iPhone makes no pen-down", () =>
		withTip("eraser", () => {
			const iphone = () => fingerInkEligible({ isIosApp: true, isPhone: true, toolPicked: true, penInkEnabled: true, tipMode: tipMode(), tool: "pen" });
			expect(iphone(), "premise: no finger ink with the eraser lit").toBe(false);
			const r = eraserRig("eraser-off.md");
			r.select(["free"]);
			const all = ids(r);
			const h = routerOn(r, { fingerInk: iphone, realPath: true });
			try {
				h.touch("pointerdown", 400, 500);
				drag(h, 400, 500, 440, 520, 8);
				h.touch("pointerup", 440, 520);
				expect(h.downs, "no pen-down").toEqual([]);
				expect(ids(r), "nothing erased").toEqual(all);
			} finally {
				h.router.dispose();
			}
		}));

	it("CONTROL: the same wiring with the nib lit answers finger ink on", () =>
		withTip("nib", () => {
			expect(fingerInkEligible({ isIosApp: true, isPhone: true, toolPicked: true, penInkEnabled: true, tipMode: tipMode(), tool: "pen" })).toBe(true);
		}));
});

/**
 * PIN-DRAG-TRACE-01: the bug report's record names how a pin drag ended, and nothing else changes. A finger the selection
 * took writes one selection-touch-end row at its end; a pin press that drops nothing writes a pin-drop row saying why; a
 * drop that could not be written for want of a line signature says so. Record off: no row, the same outcome.
 */
describe("the bug report's record names how a finger on the selection ended", () => {
	const settle = async () => {
		for (let i = 0; i < 20; i++) await Promise.resolve();
	};
	const notes = (type: string): string[] => captureInlinePenTrace({}).events.filter((e) => e.type === type).map((e) => e.note);
	const ends = () => notes("selection-touch-end");
	const pins = () => notes("pin-drop");
	const rows = () => ({ ends: ends(), pins: pins() });
	const record = (r: ReturnType<typeof dragRig>) => JSON.stringify(inlineInk.attachments(r.path));
	const pinOf = (r: ReturnType<typeof dragRig>) =>
		attachPinsOf(r.overlay as never, inlineInk.attachments(r.path), inlineInk.strokes(r.path), inlineInk.generation(r.path))[0]!;
	const recording = async (on: boolean, body: () => Promise<void>) => {
		setDiagnosticsEnabled(on);
		clearInlinePenTrace();
		try {
			await body();
		} finally {
			setDiagnosticsEnabled(false);
			clearInlinePenTrace();
		}
	};
	/** A finger on g1's pin, dragged past the pad, not lifted; the rig, its router, the pin and the record before. */
	const pinDrag = (name: string) => {
		const r = dragRig(name);
		r.select(G1);
		const pin = pinOf(r);
		const saved = record(r);
		const h = routerOn(r);
		h.touch("pointerdown", pin.at.x, pin.at.y - 13);
		h.touch("pointermove", pin.at.x + 40, pin.at.y + 30);
		h.touch("pointermove", pin.at.x + 80, pin.at.y + 120);
		expect((r.o.pinPress as { moved?: boolean } | null)?.moved, "the finger works the pin, past the pad").toBe(true);
		return { r, h, pin, saved, end: { x: pin.at.x + 80, y: pin.at.y + 120 } };
	};
	const press = (x: number, y: number) => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });

	it("a finger lifts a pin drag: one end row, lifted, then the drop's own row, hooked", () =>
		recording(true, async () => {
			const d = pinDrag("trace-pin-lift.md");
			try {
				d.h.touch("pointerup", d.end.x, d.end.y);
				await settle();
				expect(record(d.r), "control: the drop re-hooks").not.toBe(d.saved);
				expect(rows(), "the rows").toEqual({ ends: ["touch the selection took: lifted"], pins: [expect.stringMatching(/^at rest, hooked, /)] });
			} finally {
				d.h.router.dispose();
			}
		}));

	it("a finger's pin drag cancelled: end row cancelled, pin-drop row cancelled, the hook stays", () =>
		recording(true, async () => {
			const d = pinDrag("trace-pin-cancel.md");
			try {
				d.h.touch("pointercancel", d.end.x, d.end.y);
				await settle();
				expect(record(d.r), "the hook and the saved record stay").toBe(d.saved);
				expect(rows(), "the rows").toEqual({ ends: ["touch the selection took: cancelled"], pins: ["at rest, cancelled"] });
			} finally {
				d.h.router.dispose();
			}
		}));

	it("a pin press that never moved past the pad drops nothing: pin-drop row not moved", () =>
		recording(true, async () => {
			const r = dragRig("trace-pin-still.md");
			r.select(G1);
			const pin = pinOf(r);
			const saved = record(r);
			r.o.lassoDown(press(pin.at.x, pin.at.y), "touch");
			expect(r.o.pinPress, "control: the press is on the pin").not.toBeNull();
			r.o.lassoUp();
			await settle();
			expect(record(r), "nothing is written").toBe(saved);
			expect(rows(), "the rows").toEqual({ ends: [], pins: ["at rest, not moved"] });
		}));

	it("a pin press a lost contact never lifted, let go at the next press: pin-drop row never lifted", () =>
		recording(true, async () => {
			const r = dragRig("trace-pin-unlifted.md");
			r.select(G1);
			const pin = pinOf(r);
			r.o.lassoDown(press(pin.at.x, pin.at.y), "touch");
			expect(r.o.pinPress, "control: the press is on the pin").not.toBeNull();
			r.o.lassoDown(press(FREE.x, FREE.y + 200), "touch");
			expect(rows(), "the rows").toEqual({ ends: [], pins: ["at rest, never lifted"] });
		}));

	it("a second finger ends a finger's pin drag as a pinch: end row ended by a pinch, pin-drop row reset, the hook stays", () =>
		recording(true, async () => {
			const d = pinDrag("trace-pin-pinch.md");
			try {
				d.h.touch("pointerdown", 400, 400, { id: 32 });
				await settle();
				expect(d.r.o.pinPress, "no pin press left").toBeNull();
				expect(record(d.r), "the hook and the saved record stay").toBe(d.saved);
				expect(rows(), "the rows").toEqual({ ends: ["touch the selection took: ended by a pinch"], pins: ["at rest, reset"] });
			} finally {
				d.h.router.dispose();
			}
		}));

	it("a pen landing ends a finger's pin drag: end row ended by a pen landing, pin-drop row cancelled, the hook stays", () =>
		recording(true, async () => {
			const d = pinDrag("trace-pin-pen.md");
			try {
				d.h.pen("pointerdown", 400, 500);
				await settle();
				expect(record(d.r), "the hook and the saved record stay").toBe(d.saved);
				expect(rows(), "the rows").toEqual({ ends: ["touch the selection took: ended by a pen landing"], pins: ["at rest, cancelled"] });
			} finally {
				d.h.router.dispose();
			}
		}));

	it("the scroller losing the capture ends a finger's pin drag: end row ended by lostpointercapture, and the drop hooks", () =>
		recording(true, async () => {
			const d = pinDrag("trace-pin-capture.md");
			try {
				d.h.touch("lostpointercapture", d.end.x, d.end.y, { target: d.h.el });
				await settle();
				expect(record(d.r), "a capture loss ends it as a lift: the drop re-hooks").not.toBe(d.saved);
				expect(rows(), "the rows").toEqual({ ends: ["touch the selection took: ended by lostpointercapture"], pins: [expect.stringMatching(/^at rest, hooked, /)] });
			} finally {
				d.h.router.dispose();
			}
		}));

	it("a finger's box drag cancelled, off the pin: end row cancelled, no pin-drop row", () =>
		recording(true, async () => {
			const r = dragRig("trace-box-cancel.md");
			r.select(["free"]);
			const before = r.at("free");
			const h = routerOn(r);
			try {
				h.touch("pointerdown", FREE.x, FREE.y);
				h.touch("pointermove", FREE.x + 30, FREE.y + 10);
				h.touch("pointercancel", FREE.x + 30, FREE.y + 10);
				expect(r.at("free"), "control: the box goes back").toEqual(before);
				expect(rows(), "the rows").toEqual({ ends: ["touch the selection took: cancelled"], pins: [] });
			} finally {
				h.router.dispose();
			}
		}));

	it("a pin drop with no line signature says so: pin-drop row no signature, the hook stays", () =>
		recording(true, async () => {
			const d = pinDrag("trace-pin-nosig.md");
			try {
				(d.r.anchors as unknown as { sig: unknown }).sig = null;
				d.h.touch("pointerup", d.end.x, d.end.y);
				await settle();
				expect(record(d.r), "nothing is written").toBe(d.saved);
				expect(rows(), "the rows").toEqual({ ends: ["touch the selection took: lifted"], pins: [expect.stringMatching(/^at rest, no signature, /)] });
			} finally {
				d.h.router.dispose();
			}
		}));

	it("record off: the same ends write no row, and each ends as it does with record on", () =>
		recording(false, async () => {
			/** One finger pin drag ended by `end`, read after a settle: whether the saved record changed. */
			const endPin = async (name: string, end: "pointerup" | "pointercancel", unsigned = false) => {
				const d = pinDrag(name);
				try {
					if (unsigned) (d.r.anchors as unknown as { sig: unknown }).sig = null;
					d.h.touch(end, d.end.x, d.end.y);
					await settle();
					return record(d.r) !== d.saved;
				} finally {
					d.h.router.dispose();
				}
			};
			expect(await endPin("trace-off-lift.md", "pointerup"), "lifted: re-hooks").toBe(true);
			expect(await endPin("trace-off-cancel.md", "pointercancel"), "cancelled: stays").toBe(false);
			expect(await endPin("trace-off-nosig.md", "pointerup", true), "no signature: stays").toBe(false);
			const still = dragRig("trace-off-still.md");
			still.select(G1);
			const stillSaved = record(still);
			const pin = pinOf(still);
			still.o.lassoDown(press(pin.at.x, pin.at.y), "touch");
			still.o.lassoUp();
			await settle();
			expect(record(still), "not moved: stays").toBe(stillSaved);
			expect(captureInlinePenTrace({}).events, "no row of any kind").toEqual([]);
		}));
});
