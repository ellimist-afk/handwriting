import { afterEach, describe, expect, it } from "vitest";
import { setMouseInk } from "../inline/MouseInk";
import { BoardPenRules, type BoardInput, type BoardRoute } from "./BoardPenRules";

afterEach(() => {
	setMouseInk(false);
});

function setup() {
	const palm = { blocks: false, started: 0, ended: 0, hovers: 0 };
	const rules = new BoardPenRules({
		penStrokeStarted: () => void palm.started++,
		penStrokeEnded: () => void palm.ended++,
		penHoverSeen: () => void palm.hovers++,
		blocksNewTouch: () => palm.blocks,
	});
	const p = (type: string, pointerType: string, pointerId: number, now: number, more: Partial<BoardInput> = {}): BoardRoute =>
		rules.pointer({ type, pointerType, pointerId, ...more }, now);
	const m = (type: string, pointerType: string | undefined, now: number, more: Partial<BoardInput> = {}): BoardRoute =>
		rules.mouse({ type, pointerType, ...more }, now);
	const t = (type: string, now: number): BoardRoute => rules.touch({ type }, now);
	return { rules, palm, p, m, t };
}

const to = (r: BoardRoute) => (r.to === "ink" ? `ink:${r.phase}` : r.to);

describe("board pen rules", () => {
	it("a pen contact is ink from down to lift, and none of its events reach the board", () => {
		const { p, m, palm } = setup();
		expect(to(p("pointerdown", "pen", 2, 1000))).toBe("ink:down");
		expect(to(m("mousedown", undefined, 1000))).toBe("eat");
		expect(to(p("pointermove", "pen", 2, 1010))).toBe("ink:move");
		expect(to(m("mousemove", undefined, 1010))).toBe("eat");
		expect(to(p("pointerup", "pen", 2, 1020))).toBe("ink:up");
		expect(to(m("click", "pen", 1020))).toBe("eat");
		expect([palm.started, palm.ended]).toEqual([1, 1]);
	});

	it("a real mouse click 10 ms after a pen lift reaches the board: no time window after the lift", () => {
		const { p, m } = setup();
		p("pointerdown", "pen", 2, 1000);
		p("pointerup", "pen", 2, 1040);
		expect(to(m("click", "pen", 1040))).toBe("eat");
		const got = [
			p("pointerdown", "mouse", 1, 1050),
			m("mousedown", undefined, 1050),
			p("pointerup", "mouse", 1, 1060),
			m("mouseup", undefined, 1060),
			m("click", "mouse", 1060),
		].map(to);
		expect(got).toEqual(["board", "board", "board", "board", "board"]);
	});

	it("two pen taps make no card; two mouse clicks still do", () => {
		const { p, m } = setup();
		p("pointerdown", "pen", 2, 1000);
		p("pointerup", "pen", 2, 1030);
		m("click", "pen", 1030);
		p("pointerdown", "pen", 2, 1100);
		p("pointerup", "pen", 2, 1130);
		m("click", "pen", 1130);
		expect(to(m("dblclick", undefined, 1130))).toBe("eat");
		p("pointerdown", "mouse", 1, 2000);
		expect(to(m("click", "mouse", 2020))).toBe("board");
		p("pointerdown", "mouse", 1, 2100);
		expect(to(m("click", "mouse", 2120))).toBe("board");
		expect(to(m("dblclick", undefined, 2120))).toBe("board");
	});

	it("a dblclick goes with the click it follows: after a pen tap, a mouse click's dblclick reaches the board", () => {
		const { p, m } = setup();
		p("pointerdown", "pen", 2, 1000);
		p("pointerup", "pen", 2, 1030);
		m("click", "pen", 1030);
		p("pointerdown", "mouse", 1, 1080);
		m("click", "mouse", 1100);
		expect(to(m("dblclick", undefined, 1100))).toBe("board");
	});

	it("a click with no pointer type goes with the down it follows", () => {
		const { p, m } = setup();
		p("pointerdown", "pen", 2, 1000);
		p("pointerup", "pen", 2, 1030);
		expect(to(m("click", undefined, 1030))).toBe("eat");
		p("pointerdown", "mouse", 1, 1040);
		expect(to(m("click", undefined, 1050))).toBe("board");
	});

	it("the barrel opens no board menu; a mouse right click still does", () => {
		const { p, m } = setup();
		const down = p("pointerdown", "pen", 2, 1000, { button: 2, buttons: 2 });
		expect(down).toEqual({ to: "ink", phase: "down", barrel: true });
		expect(to(m("contextmenu", "pen", 1000))).toBe("eat");
		expect(to(m("contextmenu", undefined, 1001))).toBe("eat");
		expect(p("pointerup", "pen", 2, 1020)).toEqual({ to: "ink", phase: "up", barrel: true });
		p("pointerdown", "mouse", 1, 2000, { button: 2, buttons: 2 });
		expect(to(m("contextmenu", "mouse", 2000))).toBe("board");
		expect(to(m("contextmenu", undefined, 2001))).toBe("board");
	});

	it("fingers pan as stock with no pen down; a finger landing while the pen is down is eaten to its lift", () => {
		const { p, t } = setup();
		const free = [p("pointerdown", "touch", 5, 1000), t("touchstart", 1000), p("pointermove", "touch", 5, 1010), t("touchmove", 1010)];
		expect(free.map(to)).toEqual(["board", "board", "board", "board"]);
		p("pointerup", "touch", 5, 1020);
		p("pointerdown", "pen", 2, 1100);
		expect(to(p("pointerdown", "touch", 6, 1110))).toBe("eat");
		expect(to(t("touchstart", 1110))).toBe("eat");
		p("pointerup", "pen", 2, 1120);
		expect(to(p("pointermove", "touch", 6, 1130))).toBe("eat");
		expect(to(t("touchmove", 1130))).toBe("eat");
		expect(to(p("pointerup", "touch", 6, 1140))).toBe("eat");
		expect(to(p("pointerdown", "touch", 7, 1141))).toBe("board");
		expect(to(t("touchstart", 1141))).toBe("board");
	});

	it("a new touch while the palm gate holds is eaten to its lift; a pan already under way is not cut", () => {
		const { p, t, palm } = setup();
		p("pointerdown", "touch", 5, 1000);
		palm.blocks = true;
		expect(to(p("pointermove", "touch", 5, 1010))).toBe("board");
		expect(to(t("touchmove", 1010))).toBe("board");
		expect(to(p("pointerdown", "touch", 6, 1020))).toBe("eat");
		palm.blocks = false;
		expect(to(p("pointermove", "touch", 6, 1030))).toBe("eat");
		expect(to(p("pointerup", "touch", 6, 1040))).toBe("eat");
	});

	it("a touch already down when the pen lands is held from the pen down to its own lift, and the pen down names it", () => {
		const { p, t } = setup();
		p("pointerdown", "touch", 4, 990);
		p("pointerup", "touch", 4, 995);
		expect(to(p("pointerdown", "touch", 5, 1000))).toBe("board");
		expect(to(p("pointermove", "touch", 5, 1010))).toBe("board");
		const down = p("pointerdown", "pen", 2, 1020);
		expect(down.to === "ink" ? down.cut : null).toEqual([5]);
		const held = [p("pointermove", "touch", 5, 1030), t("touchmove", 1030), p("pointerup", "pen", 2, 1040), p("pointermove", "touch", 5, 1050), t("touchmove", 1050)];
		expect(held.map(to)).toEqual(["eat", "eat", "ink:up", "eat", "eat"]);
		expect(to(p("pointerup", "touch", 5, 1060))).toBe("eat");
		expect(to(p("pointerdown", "touch", 6, 1070))).toBe("board");
		p("pointerup", "touch", 6, 1080);
		const next = p("pointerdown", "pen", 2, 1090);
		expect(next.to === "ink" ? next.cut : null).toBeUndefined();
	});

	it("pen hover reaches the board and tells the palm gate; a second pen contact while one is down is eaten", () => {
		const { p, palm } = setup();
		expect(to(p("pointermove", "pen", 2, 1000))).toBe("board");
		expect(palm.hovers).toBe(1);
		p("pointerdown", "pen", 2, 1010);
		expect(to(p("pointerdown", "pen", 3, 1020))).toBe("eat");
		expect(to(p("pointermove", "pen", 3, 1030))).toBe("eat");
		expect(to(p("pointerup", "pen", 2, 1040))).toBe("ink:up");
	});

	it("reset drops a contact in progress", () => {
		const { rules, p } = setup();
		p("pointerdown", "pen", 2, 1000);
		rules.reset();
		expect(rules.penDown).toBe(false);
		expect(to(p("pointerdown", "touch", 6, 1010))).toBe("board");
	});

	it("a pen move with nothing pressed after its down is a lift that never came: the stroke ends there, and a finger after it reaches the board", () => {
		const { p, t, palm } = setup();
		const got = [
			p("pointerdown", "pen", 1, 1000, { button: 0, buttons: 1, pressure: 0.4 }),
			p("pointermove", "pen", 1, 1010, { buttons: 1, pressure: 0.4 }),
			p("pointermove", "pen", 1, 1020, { buttons: 0, pressure: 0 }),
			p("pointerdown", "touch", 5, 1030),
			t("touchstart", 1030),
		].map(to);
		expect(got).toEqual(["ink:down", "ink:move", "ink:cancel", "board", "board"]);
		expect([palm.started, palm.ended], "the palm gate's stroke").toEqual([1, 1]);
	});
});

describe("board pen rules: mouse ink", () => {
	it("with mouse ink on, a mouse's left-button contact is ink from down to lift, and none of its events reach the board", () => {
		setMouseInk(true);
		const { p, m, palm } = setup();
		const got = [
			p("pointerdown", "mouse", 1, 1000, { button: 0, buttons: 1 }),
			m("mousedown", undefined, 1000),
			p("pointermove", "mouse", 1, 1010, { buttons: 1 }),
			m("mousemove", undefined, 1010),
			p("pointerup", "mouse", 1, 1020, { button: 0, buttons: 0 }),
			m("mouseup", undefined, 1020),
			m("click", "mouse", 1020),
		].map(to);
		expect(got).toEqual(["ink:down", "eat", "ink:move", "eat", "ink:up", "eat", "eat"]);
		expect([palm.started, palm.ended]).toEqual([0, 0]);
	});

	it("with mouse ink on, a mouse ink down holds a touch already down to its own lift, and names it", () => {
		setMouseInk(true);
		const { p } = setup();
		p("pointerdown", "touch", 5, 1000);
		p("pointermove", "touch", 5, 1010);
		const down = p("pointerdown", "mouse", 1, 1020, { button: 0, buttons: 1 });
		expect(down.to === "ink" ? [down.phase, down.cut] : null).toEqual(["down", [5]]);
		const got = [
			p("pointermove", "touch", 5, 1030),
			p("pointerup", "mouse", 1, 1040, { button: 0, buttons: 0 }),
			p("pointermove", "touch", 5, 1050),
			p("pointerup", "touch", 5, 1060),
			p("pointerdown", "touch", 6, 1070),
		].map(to);
		expect(got).toEqual(["eat", "ink:up", "eat", "eat", "board"]);
	});

	it("with mouse ink on, two mouse taps make no card", () => {
		setMouseInk(true);
		const { p, m } = setup();
		for (const at of [1000, 1100]) {
			p("pointerdown", "mouse", 1, at, { button: 0, buttons: 1 });
			p("pointerup", "mouse", 1, at + 20, { button: 0, buttons: 0 });
			m("click", "mouse", at + 20);
		}
		expect(to(m("dblclick", undefined, 1120))).toBe("eat");
	});

	it("with mouse ink on, a mouse's right button and a hover stay the board's: its menu still opens", () => {
		setMouseInk(true);
		const { p, m } = setup();
		expect(to(p("pointermove", "mouse", 1, 990, { buttons: 0 }))).toBe("board");
		expect(to(p("pointerdown", "mouse", 1, 1000, { button: 2, buttons: 2 }))).toBe("board");
		expect(to(m("contextmenu", "mouse", 1000))).toBe("board");
		expect(to(p("pointerup", "mouse", 1, 1010, { button: 2, buttons: 0 }))).toBe("board");
	});

	it("with mouse ink off, a mouse's left button is stock, and its mouseup and click right after a pen lift reach the board", () => {
		const { p, m } = setup();
		p("pointerdown", "pen", 2, 1000);
		p("pointerup", "pen", 2, 1040);
		const got = [
			p("pointerdown", "mouse", 1, 1050, { button: 0, buttons: 1 }),
			m("mousedown", undefined, 1050),
			p("pointerup", "mouse", 1, 1060, { button: 0, buttons: 0 }),
			m("mouseup", undefined, 1060),
			m("click", "mouse", 1060),
		].map(to);
		expect(got).toEqual(["board", "board", "board", "board", "board"]);
	});

	it("with mouse ink on, a pen landing while a mouse-ink contact is down is eaten, and the mouse stroke goes on", () => {
		setMouseInk(true);
		const { p, palm } = setup();
		expect(to(p("pointerdown", "mouse", 1, 1000, { button: 0, buttons: 1 }))).toBe("ink:down");
		expect(to(p("pointerdown", "pen", 2, 1010))).toBe("eat");
		expect(palm.started).toBe(0);
		expect(to(p("pointermove", "mouse", 1, 1020, { buttons: 1 }))).toBe("ink:move");
		expect(to(p("pointerup", "mouse", 1, 1030, { button: 0, buttons: 0 }))).toBe("ink:up");
	});

	it("with mouse ink on, a mouse move with no button down after an ink down is a lift that never came: the stroke ends, and the mouse's moves after it are the board's", () => {
		setMouseInk(true);
		const { p, m } = setup();
		const got = [
			p("pointerdown", "mouse", 1, 1000, { button: 0, buttons: 1, pressure: 0.5 }),
			p("pointermove", "mouse", 1, 1010, { buttons: 1, pressure: 0.5 }),
			p("pointermove", "mouse", 1, 1020, { buttons: 0, pressure: 0 }),
			p("pointermove", "mouse", 1, 1030, { buttons: 0, pressure: 0 }),
			m("mousemove", undefined, 1030),
		].map(to);
		expect(got).toEqual(["ink:down", "ink:move", "ink:cancel", "board", "board"]);
	});
});

describe("board pen rules: a pen's compat mouse events", () => {
	it("a pen contact's compat mouse events are the contact's from down to lift, its mouseup after the lift too: none reach the board", () => {
		const { p, m } = setup();
		const got = [
			p("pointerdown", "pen", 2, 1000),
			m("mousedown", undefined, 1000),
			p("pointermove", "pen", 2, 1010),
			m("mousemove", undefined, 1010),
			p("pointerup", "pen", 2, 1020),
			m("mouseup", undefined, 1020),
			m("click", "pen", 1020),
		].map(to);
		expect(got).toEqual(["ink:down", "eat", "ink:move", "eat", "ink:up", "eat", "eat"]);
	});
});
