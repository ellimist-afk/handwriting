import { afterEach, describe, expect, it, vi } from "vitest";
import { setMouseInk } from "../inline/MouseInk";
import { PalmGate } from "../input/PalmGate";
import { BoardPenRouter, type BoardButton } from "./BoardPenRouter";
import type { BoardPalm } from "./BoardPenRules";

afterEach(() => {
	setMouseInk(false);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function ev(type: string, pointerType?: string, pointerId = 1, more: Record<string, unknown> = {}): Event {
	const e = new Event(type, { cancelable: true });
	Object.assign(e, { pointerType, pointerId, button: 0, buttons: 0, ...more });
	return e;
}

function setup() {
	const frame = Object.assign(new EventTarget(), { captured: [] as number[], setPointerCapture(id: number) { this.captured.push(id); } });
	const sink: string[] = [];
	const board: string[] = [];
	const router = new BoardPenRouter(
		frame,
		{
			down: (e, barrel) => sink.push(`down:${e.pointerId}:${barrel}`),
			move: (e) => sink.push(`move:${e.pointerId}`),
			up: (e) => sink.push(`up:${e.pointerId}`),
			cancel: () => sink.push("cancel"),
		},
		{ penStrokeStarted: () => undefined, penStrokeEnded: () => undefined, penHoverSeen: () => undefined, blocksNewTouch: () => false },
		() => 1000
	);
	router.mount();
	for (const t of ["pointerdown", "pointermove", "pointerup", "click", "dblclick", "contextmenu", "touchstart"]) frame.addEventListener(t, (e) => board.push(`${t}:${(e as unknown as { pointerType?: string }).pointerType ?? ""}`));
	return { frame, sink, board, router };
}

describe("board pen router on the frame", () => {
	it("a pen stroke goes to the ink and the board sees none of it; the frame captures the pen", () => {
		const { frame, sink, board } = setup();
		const evs = [ev("pointerdown", "pen", 7), ev("pointermove", "pen", 7), ev("pointerup", "pen", 7), ev("click", "pen", 7)];
		for (const e of evs) frame.dispatchEvent(e);
		expect(sink).toEqual(["down:7:false", "move:7", "up:7"]);
		expect(board).toEqual([]);
		expect(evs.every((e) => e.defaultPrevented)).toBe(true);
		expect(frame.captured).toEqual([7]);
	});

	it("a mouse click right after the pen lift reaches the board, untouched", () => {
		const { frame, sink, board } = setup();
		frame.dispatchEvent(ev("pointerdown", "pen", 7));
		frame.dispatchEvent(ev("pointerup", "pen", 7));
		const click = ev("click", "mouse", 1);
		frame.dispatchEvent(ev("pointerdown", "mouse", 1));
		frame.dispatchEvent(click);
		expect(board).toEqual(["pointerdown:mouse", "click:mouse"]);
		expect(click.defaultPrevented).toBe(false);
		expect(sink).toEqual(["down:7:false", "up:7"]);
	});

	it("unmount ends a stroke in progress and takes the listeners off", () => {
		const { frame, sink, board, router } = setup();
		frame.dispatchEvent(ev("pointerdown", "pen", 7));
		router.unmount();
		expect(sink).toEqual(["down:7:false", "cancel"]);
		expect(router.mounted).toBe(false);
		frame.dispatchEvent(ev("pointermove", "pen", 7));
		frame.dispatchEvent(ev("pointerdown", "pen", 8));
		expect(sink).toEqual(["down:7:false", "cancel"]);
		expect(board).toEqual(["pointermove:pen", "pointerdown:pen"]);
	});

	it("with mouse ink on, a mouse's left-button drag goes to the ink and the board sees none of it", () => {
		setMouseInk(true);
		const { frame, sink, board } = setup();
		const evs = [ev("pointerdown", "mouse", 1, { buttons: 1 }), ev("pointermove", "mouse", 1, { buttons: 1 }), ev("pointerup", "mouse", 1), ev("click", "mouse", 1)];
		for (const e of evs) frame.dispatchEvent(e);
		expect(sink).toEqual(["down:1:false", "move:1", "up:1"]);
		expect(board).toEqual([]);
	});
});

function keysRig() {
	const state = { leaf: "note" as "note" | "board", focused: null as { blur(): void } | null, text: "abc", inkUndos: 0 };
	const editor = { blur: () => void (state.focused = null) };
	state.focused = editor;
	const ctrlZ = (): void => {
		if (state.focused) state.text = state.text.slice(0, -1);
		else if (state.leaf === "board") state.inkUndos++;
		else state.text = state.text.slice(0, -1);
	};
	const frame = Object.assign(new EventTarget(), { setPointerCapture: () => undefined });
	const sink: string[] = [];
	const board: string[] = [];
	const router = new BoardPenRouter(
		frame,
		{ down: () => sink.push("down"), move: () => undefined, up: () => sink.push("up"), cancel: () => undefined },
		{ penStrokeStarted: () => undefined, penStrokeEnded: () => undefined, penHoverSeen: () => undefined, blocksNewTouch: () => false },
		() => 1000,
		{ activateBoard: () => void (state.leaf = "board"), focusedEditor: () => state.focused }
	);
	router.mount();
	for (const t of ["pointerdown", "mousedown", "click"]) frame.addEventListener(t, () => board.push(t));
	return { state, ctrlZ, frame, sink, board };
}

describe("board pen router: the keys follow a claimed pen", () => {
	it("a note editor holds focus, the pen inks on the board, Ctrl+Z: the ink is undone and the text is the same", () => {
		const { state, ctrlZ, frame, sink, board } = keysRig();
		frame.dispatchEvent(ev("pointerdown", "pen", 7));
		frame.dispatchEvent(ev("pointerup", "pen", 7));
		ctrlZ();
		expect(state.inkUndos).toBe(1);
		expect(state.text).toBe("abc");
		expect([state.leaf, state.focused]).toEqual(["board", null]);
		expect(sink).toEqual(["down", "up"]);
		expect(board).toEqual([]);
	});

	it("a touch or a stock mouse click moves no keys: only an ink contact claims them", () => {
		const { state, frame } = keysRig();
		frame.dispatchEvent(ev("pointerdown", "touch", 5));
		frame.dispatchEvent(ev("pointerdown", "mouse", 1, { buttons: 1 }));
		expect(state.leaf).toBe("note");
		expect(state.focused).not.toBeNull();
	});
});

function palmRig(opts: { sameTarget?: boolean; button?: BoardButton; palmNear?: () => boolean; gate?: BoardPalm; now?: () => number } = {}) {
	const frame = Object.assign(new EventTarget(), { setPointerCapture: () => undefined });
	const win: EventTarget = opts.sameTarget ? frame : new EventTarget();
	const sink: string[] = [];
	const router = new BoardPenRouter(
		frame,
		{ down: () => sink.push("down"), move: () => sink.push("move"), up: () => sink.push("up"), cancel: () => sink.push("cancel") },
		opts.gate ?? { penStrokeStarted: () => undefined, penStrokeEnded: () => undefined, penHoverSeen: () => undefined, blocksNewTouch: opts.palmNear ?? (() => false) },
		opts.now ?? (() => 1000),
		null,
		opts.button ?? null
	);
	router.mount();
	const view = { x: 0, y: 0, scale: 0.5664 };
	const board = { gestures: 0, rings: 0, menus: 0 };
	const at = (x: number, y: number) => ({ x: x / view.scale + view.x, y: y / view.scale + view.y });
	frame.addEventListener("pointerdown", (ev) => {
		const t = ev as PointerEvent;
		if (t.pointerType !== "touch" || !t.isPrimary) return;
		const fingers = [{ id: t.pointerId, x: t.clientX, y: t.clientY, pos: at(t.clientX, t.clientY) }];
		let moved = false;
		let pressed = false;
		let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
			timer = null;
			pressed = true;
			board.rings++;
		}, 600);
		const join = (e: Event): void => {
			const k = e as PointerEvent;
			if (k.pointerType === "touch" && !k.isPrimary) fingers.push({ id: k.pointerId, x: k.clientX, y: k.clientY, pos: at(k.clientX, k.clientY) });
		};
		const move = (e: Event): void => {
			const k = e as PointerEvent;
			const f = k.pointerType === "touch" ? fingers.find((g) => g.id === k.pointerId) : undefined;
			if (!f) return;
			f.x = k.clientX;
			f.y = k.clientY;
			if (!moved && k.pointerId === t.pointerId && Math.hypot(k.clientX - t.clientX, k.clientY - t.clientY) > 5) {
				if (timer) clearTimeout(timer);
				timer = null;
				moved = true;
			}
			const [a, b] = fingers;
			if (pressed || !a) return;
			if (!b) {
				const now = at(a.x, a.y);
				view.x += a.pos.x - now.x;
				view.y += a.pos.y - now.y;
				return;
			}
			const was = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y);
			const ma = at(a.x, a.y);
			const mb = at(b.x, b.y);
			const is = Math.hypot(ma.x - mb.x, ma.y - mb.y);
			if (was > 0 && is > 0) view.scale = (view.scale * is) / was;
			const na = at(a.x, a.y);
			const nb = at(b.x, b.y);
			view.x += (a.pos.x + b.pos.x) / 2 - (na.x + nb.x) / 2;
			view.y += (a.pos.y + b.pos.y) / 2 - (na.y + nb.y) / 2;
			a.pos = at(a.x, a.y);
			b.pos = at(b.x, b.y);
		};
		const end = (): void => {
			win.removeEventListener("pointerdown", join);
			win.removeEventListener("pointermove", move);
			win.removeEventListener("pointerup", lift);
			win.removeEventListener("pointercancel", lift);
			if (timer) clearTimeout(timer);
			timer = null;
			board.gestures--;
			if (!moved && pressed) frame.dispatchEvent(new Event("contextmenu", { cancelable: true }));
		};
		const lift = (e: Event): void => {
			const k = e as PointerEvent;
			if (k.pointerType !== "touch") return;
			if (k.pointerId === t.pointerId && !moved) return end();
			const i = fingers.findIndex((g) => g.id === k.pointerId);
			if (i < 0) return;
			fingers.splice(i, 1);
			if (fingers.length === 0) end();
		};
		win.addEventListener("pointerdown", join);
		win.addEventListener("pointermove", move);
		win.addEventListener("pointerup", lift);
		win.addEventListener("pointercancel", lift);
		board.gestures++;
	});
	frame.addEventListener("contextmenu", () => void board.menus++);
	if (!opts.sameTarget) {
		const pick = (e: PointerEvent) => ({ pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: e.isPrimary, clientX: e.clientX, clientY: e.clientY });
		for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) {
			frame.addEventListener(type, (e) => void win.dispatchEvent(Object.assign(new Event(type), pick(e as PointerEvent))));
		}
	}
	const send = (type: string, pointerType: string, id: number, x: number, y: number, primary = true, size = 0): void => {
		frame.dispatchEvent(ev(type, pointerType, id, { clientX: x, clientY: y, isPrimary: primary, view: win, buttons: type === "pointerup" ? 0 : 1, width: size, height: size }));
	};
	const camNow = () => ({ ...view });
	const shift = (from: { x: number; y: number; scale: number }) =>
		Math.hypot(view.x - from.x, view.y - from.y) * from.scale + Math.abs(view.scale - from.scale);
	return { frame, router, send, camNow, shift, board, sink };
}

describe("board pen router: a palm already down when the pen lands", () => {
	it("a palm moving, then a pen stroke: the camera is still from the pen down to the lift, and the stroke is ink", () => {
		const { send, camNow, shift, board, sink } = palmRig();
		send("pointerdown", "touch", 5, 400, 500);
		send("pointermove", "touch", 5, 420, 510);
		send("pointermove", "touch", 5, 440, 520);
		expect(board.gestures, "premise: the palm pans the board before the pen").toBe(1);
		const before = camNow();
		const during: number[] = [];
		send("pointerdown", "pen", 7, 300, 300);
		during.push(shift(before));
		for (let i = 1; i <= 4; i++) {
			send("pointermove", "touch", 5, 440 + 14 * i, 520 + 7 * i);
			during.push(shift(before));
			send("pointermove", "pen", 7, 300 + 20 * i, 300);
			during.push(shift(before));
		}
		send("pointerup", "pen", 7, 380, 300);
		during.push(shift(before));
		expect(during, "the board moved under the pen with the palm").toEqual(during.map(() => 0));
		expect(board.gestures, "the board's pan with the palm ended at the pen down").toBe(0);
		expect(sink).toEqual(["down", "move", "move", "move", "move", "up"]);
	});

	it("the palm still moving after the pen lifts: the camera is still to the palm's lift; then a new finger pans 1:1", () => {
		const { send, camNow, shift, board } = palmRig();
		send("pointerdown", "touch", 5, 400, 500);
		send("pointermove", "touch", 5, 440, 520);
		send("pointerdown", "pen", 7, 300, 300);
		const still = camNow();
		send("pointermove", "pen", 7, 340, 300);
		send("pointerup", "pen", 7, 340, 300);
		const after: number[] = [];
		for (let i = 1; i <= 4; i++) {
			send("pointermove", "touch", 5, 440 + 14 * i, 520 + 7 * i);
			after.push(shift(still));
		}
		send("pointerup", "touch", 5, 496, 548);
		after.push(shift(still));
		expect(after, "the board moved with the palm after the pen lift, or jumped at its lift").toEqual(after.map(() => 0));
		send("pointerdown", "touch", 8, 600, 400);
		const start = camNow();
		send("pointermove", "touch", 8, 630, 420);
		expect(shift(start)).toBeCloseTo(Math.hypot(30, 20), 9);
		send("pointermove", "touch", 8, 660, 440);
		expect(shift(start)).toBeCloseTo(Math.hypot(60, 40), 9);
		send("pointerup", "touch", 8, 660, 440);
		expect(board.gestures).toBe(0);
	});

	it("a still palm under a pen stroke that runs past 600 ms from the palm's down: no ring and no menu", () => {
		vi.useFakeTimers();
		const { send, board } = palmRig();
		send("pointerdown", "touch", 5, 400, 500);
		send("pointermove", "touch", 5, 401, 501);
		vi.advanceTimersByTime(200);
		send("pointerdown", "pen", 7, 300, 300);
		for (let i = 1; i <= 8; i++) {
			vi.advanceTimersByTime(100);
			send("pointermove", "touch", 5, 401 + (i % 2) * 3, 501);
			send("pointermove", "pen", 7, 300 + 10 * i, 300);
		}
		send("pointerup", "pen", 7, 380, 300);
		vi.advanceTimersByTime(500);
		send("pointerup", "touch", 5, 404, 501);
		expect([board.rings, board.menus, board.gestures]).toEqual([0, 0, 0]);
	});

	it("a palm held still 700 ms before the pen: its ring is the board's own long press, before any pen; no menu at the pen down or the palm's lift, no move", () => {
		vi.useFakeTimers();
		const { send, camNow, shift, board } = palmRig();
		send("pointerdown", "touch", 5, 400, 500);
		vi.advanceTimersByTime(700);
		expect(board.rings, "premise: the board's long press, with no pen near").toBe(1);
		const before = camNow();
		send("pointerdown", "pen", 7, 300, 300);
		for (let i = 1; i <= 4; i++) {
			vi.advanceTimersByTime(100);
			send("pointermove", "touch", 5, 400 + 14 * i, 500 + 7 * i);
			send("pointermove", "pen", 7, 300 + 10 * i, 300);
		}
		send("pointerup", "pen", 7, 340, 300);
		send("pointerup", "touch", 5, 456, 528);
		expect([board.rings, board.menus, board.gestures]).toEqual([1, 0, 0]);
		expect(shift(before)).toBe(0);
	});

	it("the router hears its own pointercancel: the palm stays held to its real lift, and the board never moves after the pen down", () => {
		const { send, camNow, shift, board, sink } = palmRig({ sameTarget: true });
		send("pointerdown", "touch", 5, 400, 500);
		send("pointermove", "touch", 5, 440, 520);
		const before = camNow();
		send("pointerdown", "pen", 7, 300, 300);
		expect(board.gestures, "the board's pan with the palm ended at the pen down").toBe(0);
		const after: number[] = [];
		send("pointermove", "touch", 5, 460, 530);
		after.push(shift(before));
		send("pointerup", "pen", 7, 300, 300);
		for (let i = 1; i <= 3; i++) {
			send("pointermove", "touch", 5, 460 + 14 * i, 530 + 7 * i);
			after.push(shift(before));
		}
		send("pointerup", "touch", 5, 502, 551);
		after.push(shift(before));
		expect(after).toEqual(after.map(() => 0));
		expect(sink).toEqual(["down", "up"]);
		send("pointerdown", "touch", 8, 600, 400);
		const start = camNow();
		send("pointermove", "touch", 8, 630, 400);
		expect(shift(start)).toBeCloseTo(30, 9);
	});

	it("a second finger after the pen lift, the palm still down: no pinch with the held palm, no jump; after the palm lifts a fresh finger pans 1:1", () => {
		const { send, camNow, shift, board } = palmRig();
		send("pointerdown", "touch", 5, 400, 500);
		send("pointermove", "touch", 5, 440, 520);
		send("pointerdown", "pen", 7, 300, 300);
		send("pointermove", "pen", 7, 340, 300);
		send("pointerup", "pen", 7, 340, 300);
		const still = camNow();
		const seen: number[] = [];
		send("pointerdown", "touch", 8, 600, 400, false);
		for (let i = 1; i <= 3; i++) {
			send("pointermove", "touch", 8, 600 + 30 * i, 400 + 10 * i, false);
			seen.push(shift(still));
		}
		send("pointerup", "touch", 8, 690, 430, false);
		send("pointerup", "touch", 5, 440, 520);
		seen.push(shift(still));
		expect(seen, "the board pinched or panned with the held palm").toEqual(seen.map(() => 0));
		expect(board.gestures).toBe(0);
		send("pointerdown", "touch", 9, 500, 300);
		const start = camNow();
		send("pointermove", "touch", 9, 540, 330);
		expect(shift(start)).toBeCloseTo(50, 9);
		send("pointerup", "touch", 9, 540, 330);
		expect(board.gestures).toBe(0);
	});
});

function buttonRig(gate?: BoardPalm) {
	const BUTTON = { x: 500, y: 300 };
	const state = { now: 1000, palmNear: false, presses: 0, on: null as string | null };
	const rig = palmRig({
		gate,
		button: {
			at: (e) => Math.max(Math.abs(e.clientX - BUTTON.x), Math.abs(e.clientY - BUTTON.y)) <= (e.pointerType === "touch" ? 22 : 14),
			press: () => void state.presses++,
			hover: () => undefined,
			hoverOff: () => undefined,
		},
		palmNear: () => state.palmNear,
		now: () => state.now,
	});
	Object.assign(rig.frame, { closest: (sel: string) => (state.on !== null && sel.includes(state.on) ? {} : null) });
	const got: string[] = [];
	const types = ["pointerdown", "pointermove", "pointerup", "pointercancel", "touchstart", "touchmove", "touchend", "touchcancel", "mousedown", "mousemove", "mouseup", "click", "dblclick", "contextmenu"];
	for (const t of types) rig.frame.addEventListener(t, (e) => void got.push(`${t}:${(e as PointerEvent).pointerId}`));
	const TOUCH = { down: "touchstart", move: "touchmove", up: "touchend", cancel: "touchcancel" };
	const finger = (step: keyof typeof TOUCH, x: number, y: number, id = 5, primary = true, size = 0): void => {
		rig.send(`pointer${step}`, "touch", id, x, y, primary, size);
		rig.frame.dispatchEvent(ev(TOUCH[step], undefined, id));
	};
	const penTap = (x: number, y: number): void => {
		for (const step of ["down", "up"] as const) {
			rig.send(`pointer${step}`, "pen", 7, x, y);
			rig.frame.dispatchEvent(ev(TOUCH[step], undefined, 7));
		}
	};
	const fallout = (id = 5): void => {
		for (const t of ["mousemove", "mousedown", "mouseup"]) rig.frame.dispatchEvent(ev(t, undefined, id));
		rig.frame.dispatchEvent(ev("click", "touch", id));
	};
	const next = (): { pan: number; zoom: number; open: number } => {
		const start = rig.camNow();
		finger("down", 100, 100, 21);
		finger("move", 130, 140, 21);
		const pan = rig.shift(start);
		finger("up", 130, 140, 21);
		const before = rig.camNow().scale;
		finger("down", 200, 200, 22);
		finger("down", 300, 200, 23, false);
		finger("move", 400, 200, 23, false);
		const zoom = rig.camNow().scale / before;
		finger("up", 400, 200, 23, false);
		finger("up", 200, 200, 22);
		return { pan, zoom, open: rig.board.gestures };
	};
	return { ...rig, BUTTON, state, got, finger, penTap, fallout, next };
}

describe("board pen router: a finger on the Attach button", () => {
	const stock = (): ReturnType<ReturnType<typeof buttonRig>["next"]> => {
		const seen = buttonRig().next();
		expect(seen.pan, "premise: a finger pans the board 1:1").toBeCloseTo(50, 9);
		expect(seen.zoom, "premise: a pinch to twice the width").toBeCloseTo(2, 9);
		expect(seen.open).toBe(0);
		return seen;
	};

	it("a tap presses it once, and the board gets nothing of it: no pointer, no touch, no mouse event after it, no click", () => {
		const { BUTTON, state, got, board, sink, finger, fallout } = buttonRig();
		finger("down", BUTTON.x + 18, BUTTON.y - 18);
		finger("move", BUTTON.x + 20, BUTTON.y - 16);
		expect(state.presses, "pressed before the lift").toBe(0);
		state.now += 120;
		finger("up", BUTTON.x + 20, BUTTON.y - 16);
		fallout();
		expect(state.presses).toBe(1);
		expect(got).toEqual([]);
		expect([board.gestures, board.rings, board.menus]).toEqual([0, 0, 0]);
		expect(sink).toEqual([]);
	});

	it("after a tap the next finger pans as stock", () => {
		const { BUTTON, finger, fallout, camNow, shift } = buttonRig();
		finger("down", BUTTON.x, BUTTON.y);
		finger("up", BUTTON.x, BUTTON.y);
		fallout();
		const start = camNow();
		finger("down", 100, 100, 6);
		finger("move", 130, 140, 6);
		expect(shift(start)).toBeCloseTo(50, 9);
	});

	it("after a tap the next two fingers pinch as stock", () => {
		const { BUTTON, finger, fallout, camNow } = buttonRig();
		finger("down", BUTTON.x, BUTTON.y);
		finger("up", BUTTON.x, BUTTON.y);
		fallout();
		const start = camNow().scale;
		finger("down", 200, 200, 6);
		finger("down", 300, 200, 7, false);
		finger("move", 400, 200, 7, false);
		expect(camNow().scale / start).toBeCloseTo(2, 9);
	});

	it("only the finger's own events after it are kept from the board: a mouse moved and clicked next is the board's", () => {
		const { BUTTON, frame, got, finger, fallout, send } = buttonRig();
		finger("down", BUTTON.x, BUTTON.y);
		finger("up", BUTTON.x, BUTTON.y);
		fallout();
		send("pointermove", "mouse", 1, 100, 100);
		frame.dispatchEvent(ev("mousemove"));
		send("pointerdown", "mouse", 1, 100, 100);
		frame.dispatchEvent(ev("mousedown"));
		send("pointerup", "mouse", 1, 100, 100);
		for (const t of ["mouseup", "click"]) frame.dispatchEvent(ev(t));
		expect(got).toEqual(["pointermove:1", "mousemove:1", "pointerdown:1", "mousedown:1", "pointerup:1", "mouseup:1", "click:1"]);
	});

	type Rig = ReturnType<typeof buttonRig>;
	const noPress: Array<{ name: string; act: (r: Rig) => void; got?: string[]; ink?: string[] }> = [
		{
			name: "moves away, also when it comes back",
			act: ({ BUTTON: b, finger }) => {
				finger("down", b.x, b.y);
				finger("move", b.x + 9, b.y);
				finger("move", b.x + 90, b.y + 40);
				finger("move", b.x, b.y);
				finger("up", b.x, b.y);
			},
		},
		{
			name: "is cancelled",
			act: ({ BUTTON: b, finger }) => {
				finger("down", b.x, b.y);
				finger("cancel", b.x, b.y);
			},
		},
		{
			name: "rests on it as a palm does",
			act: ({ BUTTON: b, finger, state }) => {
				finger("down", b.x, b.y);
				vi.advanceTimersByTime(700);
				state.now += 700;
				finger("up", b.x, b.y);
			},
		},
		{
			name: "is a palm near the pen",
			act: ({ BUTTON: b, finger, state }) => {
				state.palmNear = true;
				finger("down", b.x, b.y);
				state.palmNear = false;
				finger("up", b.x, b.y);
			},
			got: ["touchend:5"],
		},
		{
			name: "lands while the pen is down",
			act: ({ BUTTON: b, finger, send }) => {
				send("pointerdown", "pen", 7, 300, 300);
				finger("down", b.x, b.y);
				finger("up", b.x, b.y);
				send("pointerup", "pen", 7, 340, 300);
			},
			ink: ["down", "up"],
		},
		{
			name: "is on it when the pen lands beside it: the pen inks",
			act: ({ BUTTON: b, finger, send }) => {
				finger("down", b.x, b.y);
				send("pointerdown", "pen", 7, 300, 300);
				finger("move", b.x + 1, b.y);
				send("pointermove", "pen", 7, 340, 300);
				send("pointerup", "pen", 7, 340, 300);
				finger("up", b.x, b.y);
			},
			ink: ["down", "move", "up"],
		},
		{
			name: "is on it when the pen comes near and goes",
			act: ({ BUTTON: b, finger, send }) => {
				finger("down", b.x, b.y);
				send("pointermove", "pen", 7, 300, 300);
				finger("up", b.x, b.y);
			},
			got: ["pointermove:7"],
		},
		{
			name: "is on it when the window loses focus",
			act: ({ BUTTON: b, finger, router }) => {
				finger("down", b.x, b.y);
				router.endContact();
				finger("up", b.x, b.y);
			},
			got: ["pointerup:5", "touchend:5"],
		},
		{
			name: "is joined by a second finger: that one is the board's",
			act: ({ BUTTON: b, finger }) => {
				finger("down", b.x, b.y);
				finger("down", 200, 200, 6, false);
				finger("move", 260, 200, 6, false);
				finger("up", b.x, b.y);
				finger("up", 260, 200, 6, false);
			},
			got: ["pointerdown:6", "pointermove:6", "pointerup:6", "touchend:6"],
		},
	];
	it.each(noPress)("one that $name presses nothing, the board gets none of it, and the next fingers pan and pinch as stock", ({ act, got = [], ink = [] }) => {
		vi.useFakeTimers();
		const rig = buttonRig();
		const start = rig.camNow();
		act(rig);
		expect(rig.state.presses).toBe(0);
		expect(rig.got).toEqual(got);
		expect(rig.sink).toEqual(ink);
		expect(rig.camNow(), "the board moved").toEqual(start);
		expect([rig.board.gestures, rig.board.rings, rig.board.menus]).toEqual([0, 0, 0]);
		expect(rig.next()).toEqual(stock());
	});

	it("a pen on the button presses it while a finger rests there, once", () => {
		const { BUTTON, state, finger, send, got, sink } = buttonRig();
		finger("down", BUTTON.x + 18, BUTTON.y);
		send("pointerdown", "pen", 7, BUTTON.x, BUTTON.y);
		send("pointerup", "pen", 7, BUTTON.x, BUTTON.y);
		finger("up", BUTTON.x + 18, BUTTON.y);
		expect(state.presses).toBe(1);
		expect([got, sink]).toEqual([[], []]);
	});

	it("a finger beside the button pans the board, and one that lands on it then joins as the board's second finger", () => {
		const { BUTTON, state, finger, camNow, shift, got } = buttonRig();
		const start = camNow();
		finger("down", BUTTON.x + 23, BUTTON.y);
		finger("move", BUTTON.x + 53, BUTTON.y + 40);
		expect(shift(start)).toBeCloseTo(50, 9);
		finger("down", BUTTON.x, BUTTON.y, 6, false);
		finger("up", BUTTON.x, BUTTON.y, 6, false);
		finger("up", BUTTON.x + 53, BUTTON.y + 40);
		expect(state.presses).toBe(0);
		expect(got.filter((t) => t.startsWith("pointer"))).toEqual(["pointerdown:5", "pointermove:5", "pointerdown:6", "pointerup:6", "pointerup:5"]);
	});

	it("a finger on Canvas's own button over it is Canvas's", () => {
		const { BUTTON, frame, state, finger, got } = buttonRig();
		Object.assign(frame, { closest: (sel: string) => (sel.includes(".canvas-menu-container") ? {} : null) });
		finger("down", BUTTON.x, BUTTON.y);
		finger("up", BUTTON.x, BUTTON.y);
		expect(state.presses).toBe(0);
		expect(got).toEqual(["pointerdown:5", "touchstart:5", "pointerup:5", "touchend:5"]);
	});

	it("a lift that never came leaves nothing held: the next fingers pan and pinch as stock, and a tap presses", () => {
		const { BUTTON, state, finger, next } = buttonRig();
		finger("down", BUTTON.x, BUTTON.y);
		expect(next()).toEqual(stock());
		finger("down", BUTTON.x, BUTTON.y, 8);
		finger("up", BUTTON.x, BUTTON.y, 8);
		expect(state.presses).toBe(1);
	});

	it("a finger elsewhere on the board whose lift never came: a tap on the button still presses", () => {
		const { BUTTON, state, finger } = buttonRig();
		finger("down", 200, 420, 11);
		finger("down", BUTTON.x, BUTTON.y, 12);
		finger("up", BUTTON.x, BUTTON.y, 12);
		expect(state.presses).toBe(1);
	});

	it("a tap that leaves the button before its lift presses nothing, though it moved no further than a tap may", () => {
		const { BUTTON, state, finger, got } = buttonRig();
		finger("down", BUTTON.x + 20, BUTTON.y);
		finger("move", BUTTON.x + 26, BUTTON.y);
		finger("up", BUTTON.x + 26, BUTTON.y);
		expect(state.presses).toBe(0);
		expect(got).toEqual([]);
	});

	it.each([
		{ where: "the Attach button", on: null, x: 500, presses: 1 },
		{ where: "Canvas's own button", on: ".canvas-controls", x: 100, presses: 0 },
	])("a palm 100 ms after the pen's tap on $where is held off; a finger 400 ms after it presses", ({ on, x, presses }) => {
		const { BUTTON, state, finger, penTap } = buttonRig(new PalmGate());
		state.on = on;
		penTap(x, BUTTON.y);
		state.on = null;
		expect(state.presses, "the pen's own press").toBe(presses);
		state.now += 100;
		finger("down", BUTTON.x, BUTTON.y);
		finger("up", BUTTON.x, BUTTON.y);
		expect(state.presses, "the palm took the press").toBe(presses);
		state.now += 300;
		finger("down", BUTTON.x, BUTTON.y);
		finger("up", BUTTON.x, BUTTON.y);
		expect(state.presses).toBe(presses + 1);
	});

	it("a pen's taps on Canvas's own button get there whole: two in 200 ms, a palm resting beside them", () => {
		const { state, finger, penTap, got } = buttonRig(new PalmGate());
		const whole = ["pointerdown:7", "touchstart:7", "pointerup:7", "touchend:7"];
		state.on = ".canvas-controls";
		penTap(100, 100);
		state.on = null;
		state.now += 100;
		finger("down", 300, 420);
		state.on = ".canvas-controls";
		state.now += 100;
		penTap(100, 100);
		expect(got).toEqual([...whole, ...whole]);
	});

	it("a pen's tap on Canvas's own button gets there whole while a finger rests on the Attach button", () => {
		const { BUTTON, state, finger, penTap, got } = buttonRig(new PalmGate());
		finger("down", BUTTON.x, BUTTON.y);
		state.on = ".canvas-controls";
		penTap(100, 100);
		state.on = null;
		finger("up", BUTTON.x, BUTTON.y);
		expect(got).toEqual(["pointerdown:7", "touchstart:7", "pointerup:7", "touchend:7"]);
		expect(state.presses).toBe(0);
	});

	it("a finger on a card's dot where it reaches over the button is Canvas's, so an arrow can be pulled from there", () => {
		const { BUTTON, state, finger, got } = buttonRig();
		state.on = ".canvas-node-connection-point";
		finger("down", BUTTON.x, BUTTON.y - 18);
		finger("move", BUTTON.x + 60, BUTTON.y + 40);
		finger("up", BUTTON.x + 60, BUTTON.y + 40);
		expect(got).toEqual(["pointerdown:5", "touchstart:5", "pointermove:5", "touchmove:5", "pointerup:5", "touchend:5"]);
		expect(state.presses).toBe(0);
	});

	it.each([
		{ name: "of palm size at its down", sizes: [90, 90], agent: "Windows NT 10.0", presses: 0 },
		{ name: "that spreads to palm size", sizes: [20, 90], agent: "Windows NT 10.0", presses: 0 },
		{ name: "of a finger's size", sizes: [20, 30], agent: "Windows NT 10.0", presses: 1 },
		{ name: "of palm size on Android, which tells no size rightly", sizes: [90, 90], agent: "Linux; Android 13", presses: 1 },
	])("a short tap $name: $presses presses, and the board hears none of it", ({ sizes, agent, presses }) => {
		vi.stubGlobal("navigator", { userAgent: agent });
		const { BUTTON, state, finger, got } = buttonRig();
		finger("down", BUTTON.x, BUTTON.y, 5, true, sizes[0]);
		finger("move", BUTTON.x + 1, BUTTON.y, 5, true, sizes[1]);
		finger("up", BUTTON.x + 1, BUTTON.y);
		expect(state.presses).toBe(presses);
		expect(got).toEqual([]);
	});
});

describe("board pen router: the window's blur", () => {
	it("a window blur during a pen stroke ends it with what was drawn, and the next finger reaches the board", () => {
		const win = new EventTarget();
		const frame = Object.assign(new EventTarget(), { ownerDocument: { defaultView: win } as unknown as Document });
		const sink: string[] = [];
		const board: string[] = [];
		let penActive = false;
		const router = new BoardPenRouter(
			frame,
			{
				down: (e) => sink.push(`down:${e.pointerId}`),
				move: (e) => sink.push(`move:${e.pointerId}`),
				up: (e) => sink.push(`up:${e.pointerId}`),
				cancel: () => sink.push("cancel"),
			},
			{ penStrokeStarted: () => void (penActive = true), penStrokeEnded: () => void (penActive = false), penHoverSeen: () => undefined, blocksNewTouch: () => penActive },
			() => 1000
		);
		router.mount();
		frame.addEventListener("pointerdown", (e) => board.push(`pointerdown:${(e as unknown as { pointerType?: string }).pointerType ?? ""}`));
		frame.dispatchEvent(ev("pointerdown", "pen", 7, { buttons: 1 }));
		frame.dispatchEvent(ev("pointermove", "pen", 7, { buttons: 1 }));
		win.dispatchEvent(new Event("blur"));
		frame.dispatchEvent(ev("pointerdown", "touch", 3, { buttons: 1 }));
		expect(sink).toEqual(["down:7", "move:7", "cancel"]);
		expect(board, "the finger after the blur").toEqual(["pointerdown:touch"]);
	});

	it("a mouse held in a card in edit, then a window blur: that contact is over, so a pen line beside the card keeps its mouse events from the board", () => {
		const win = new EventTarget();
		let inCard = true;
		const frame = Object.assign(new EventTarget(), {
			ownerDocument: { defaultView: win } as unknown as Document,
			closest: (sel: string) => (inCard && sel.includes(".canvas-node.is-editing") ? {} : null),
		});
		const sink: string[] = [];
		const board: string[] = [];
		const router = new BoardPenRouter(
			frame,
			{
				down: (e) => sink.push(`down:${e.pointerId}`),
				move: (e) => sink.push(`move:${e.pointerId}`),
				up: (e) => sink.push(`up:${e.pointerId}`),
				cancel: () => sink.push("cancel"),
			},
			{ penStrokeStarted: () => undefined, penStrokeEnded: () => undefined, penHoverSeen: () => undefined, blocksNewTouch: () => false },
			() => 1000
		);
		router.mount();
		for (const t of ["pointerdown", "mousedown"]) frame.addEventListener(t, (e) => board.push(`${t}:${(e as unknown as { pointerType?: string }).pointerType ?? ""}`));
		frame.dispatchEvent(ev("pointerdown", "mouse", 1, { buttons: 1, isPrimary: true }));
		frame.dispatchEvent(ev("mousedown", undefined, undefined, { buttons: 1 }));
		expect(board, "premise: the mouse in the card is Canvas's").toEqual(["pointerdown:mouse", "mousedown:"]);
		win.dispatchEvent(new Event("blur"));
		inCard = false;
		frame.dispatchEvent(ev("pointerdown", "pen", 2, { buttons: 1 }));
		frame.dispatchEvent(ev("mousedown", undefined, undefined, { buttons: 1 }));
		frame.dispatchEvent(ev("pointerup", "pen", 2));
		expect(sink, "the pen line beside the card").toEqual(["down:2", "up:2"]);
		expect(board, "the pen's events after the blur reached the board").toEqual(["pointerdown:mouse", "mousedown:"]);
		router.unmount();
	});
});

describe("board pen router: a pen lifted where the board does not hear it, and back with another id", () => {
	it("the first stroke ends with what was drawn, the second is drawn whole, and a finger after it reaches the board", () => {
		const { frame, sink, board } = setup();
		for (const e of [ev("pointerdown", "pen", 1), ev("pointermove", "pen", 1), ev("lostpointercapture", "pen", 1)]) frame.dispatchEvent(e);
		frame.dispatchEvent(ev("pointerdown", "pen", 2));
		frame.dispatchEvent(ev("pointerup", "pen", 1));
		for (const type of ["pointermove", "pointermove", "pointerup"]) frame.dispatchEvent(ev(type, "pen", 2));
		expect(sink).toEqual(["down:1:false", "move:1", "cancel", "down:2:false", "move:2", "move:2", "up:2"]);
		expect([board, frame.captured]).toEqual([[], [1, 2]]);
		frame.dispatchEvent(ev("pointerdown", "touch", 5));
		expect(board).toEqual(["pointerdown:touch"]);
	});

	it("a palm resting since before the first stroke: the board hears nothing of it under the second, and the next fingers pan and pinch as stock", () => {
		const { frame, state, finger, send, camNow, got, board, sink, next } = buttonRig(new PalmGate());
		finger("down", 400, 420);
		send("pointerdown", "pen", 7, 300, 300);
		const before = camNow();
		got.length = 0;
		frame.dispatchEvent(ev("lostpointercapture", "pen", 7));
		finger("move", 410, 425);
		send("pointerdown", "pen", 8, 320, 300);
		finger("move", 440, 440);
		send("pointermove", "pen", 8, 340, 300);
		send("pointerup", "pen", 8, 340, 300);
		finger("move", 470, 455);
		finger("up", 470, 455);
		expect(sink).toEqual(["down", "cancel", "down", "move", "up"]);
		expect(got).toEqual(["touchend:5"]);
		expect([camNow(), board.gestures]).toEqual([before, 0]);
		state.now += 1000;
		expect(next()).toEqual(buttonRig().next());
	});

	it.each([
		{ where: "the Attach button presses it", on: null, x: 500, presses: 1, heard: [] },
		{ where: "Canvas's own button gets there whole", on: ".canvas-controls", x: 100, presses: 0, heard: ["pointerdown:8", "pointerup:8"] },
	])("its tap on $where, and draws nothing", ({ on, x, presses, heard }) => {
		const { frame, state, send, got, sink } = buttonRig();
		send("pointerdown", "pen", 7, 300, 300);
		frame.dispatchEvent(ev("lostpointercapture", "pen", 7));
		state.on = on;
		send("pointerdown", "pen", 8, x, 300);
		send("pointerup", "pen", 8, x, 300);
		expect([state.presses, got, sink]).toEqual([presses, heard, ["down", "cancel"]]);
	});

	it("a mouse stroke is no pen's to end: a pen down beside it writes nothing, and the mouse stroke goes on", () => {
		setMouseInk(true);
		const { frame, sink, board } = setup();
		frame.dispatchEvent(ev("pointerdown", "mouse", 1, { buttons: 1 }));
		frame.dispatchEvent(ev("pointerdown", "pen", 2));
		frame.dispatchEvent(ev("pointermove", "mouse", 1, { buttons: 1 }));
		frame.dispatchEvent(ev("pointerup", "mouse", 1));
		expect([sink, board]).toEqual([["down:1:false", "move:1", "up:1"], []]);
	});
});

describe("board pen router: what a hover shows, and whose the system pointer is", () => {
	const onButton = { closest: (sel: string) => (sel.includes(".canvas-controls") ? {} : null) };
	const at = (type: string, pointerType: string, x: number, more: Record<string, unknown> = {}) => ev(type, pointerType, 1, { clientX: x, clientY: 50, ...more });

	it.each([
		{ name: "a pen in the air", events: [at("pointermove", "pen", 100)], want: ["hover"] },
		{ name: "a pen over the Attach button, as over a note's", events: [at("pointermove", "pen", 500)], want: ["hover"] },
		{ name: "a mouse", events: [at("pointermove", "mouse", 100)], want: ["away", "own"] },
		{ name: "the mouse move Windows sends at the pen's point", events: [at("pointermove", "pen", 100), at("pointermove", "mouse", 102)], want: ["hover"] },
		{ name: "a mouse somewhere else right after the pen", events: [at("pointermove", "pen", 100), at("pointermove", "mouse", 140)], want: ["hover", "away", "own"] },
		{ name: "a finger the board has", events: [at("pointerdown", "touch", 100)], want: ["away", "own"] },
		{ name: "a palm held off the board", palm: true, events: [at("pointerdown", "touch", 100), at("pointermove", "touch", 104)], want: [] },
		{ name: "a pen on Canvas's own button", target: onButton, events: [at("pointermove", "pen", 100)], want: ["away", "own"] },
	] as Array<{ name: string; events: Event[]; want: string[]; palm?: boolean; target?: object }>)("$name", ({ events, want, palm, target }) => {
		const frame = Object.assign(new EventTarget(), target ?? {});
		const told: string[] = [];
		const router = new BoardPenRouter(
			frame,
			{ down: () => undefined, move: () => undefined, up: () => undefined, cancel: () => undefined, hover: () => told.push("hover"), away: () => told.push("away"), ownPointer: () => told.push("own") },
			{ penStrokeStarted: () => undefined, penStrokeEnded: () => undefined, penHoverSeen: () => undefined, blocksNewTouch: () => palm === true },
			() => 1000,
			null,
			{ at: (e) => e.clientX === 500, press: () => undefined, hover: () => undefined, hoverOff: () => undefined }
		);
		router.mount();
		for (const e of events) frame.dispatchEvent(e);
		expect(told).toEqual(want);
		router.unmount();
	});
});
