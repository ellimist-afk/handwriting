import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { BoardInkHistory, type BoardUndoHost } from "./BoardInkHistory";

class History {
	data: unknown[] = [];
	current = 0;
	constructor(readonly max: number) {}
	canUndo(): boolean { return this.current > 0; }
	undo(): unknown { return this.canUndo() ? this.data[--this.current] : null; }
	canRedo(): boolean { return this.current < this.data.length - 1; }
	redo(): unknown { return this.canRedo() ? this.data[++this.current] : null; }
	push(t: unknown): void {
		const e = this.data;
		if (e.length - 1 > this.current) e.length = this.current + 1;
		e.push(t);
		if (e.length >= this.max) e.shift();
		this.current = e.length - 1;
	}
	replace(t: unknown): void {
		const e = this.data;
		if (e.length === 0) { e.push(t); this.current = 0; } else e[this.current] = t;
	}
}

function board(max = 100) {
	const history = new History(max);
	let card = 0;
	let pending: unknown = null;
	const run = () => { if (pending !== null) { history.push(pending); pending = null; } };
	const b = {
		history,
		cardAt: () => card,
		requestPushHistory: { run },
		land: run,
		undo() { if (history.canUndo()) card = (history.undo() as { card: number }).card; },
		redo() { if (history.canRedo()) card = (history.redo() as { card: number }).card; },
		moveCard(to: number) { card = to; pending = { card }; },
		overrideHistory() { run(); history.replace({ card }); },
	};
	history.push({ card: 0 });
	return b;
}

const s = (id: string): InkStroke => {
	const points = [{ x: 0, y: 0, pressure: 0.5, t: 0 }, { x: 10, y: 5, pressure: 0.5, t: 8 }];
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: { x: -4, y: -4, width: 18, height: 13 } };
};

function rig(max = 100) {
	const b = board(max);
	const host: BoardUndoHost = b;
	let ink: readonly InkStroke[] = [];
	const h = new BoardInkHistory(host, (strokes) => { ink = strokes; }, () => ink);
	expect(h.wrap()).toBe(true);
	const draw = (id: string) => { const before = ink; ink = [...ink, s(id)]; h.record(before, ink); };
	const read = () => `${ink.map((x) => x.id).join("") || "-"}|card${b.cardAt()}`;
	const walk = (n: number): string[] => {
		const out: string[] = [];
		for (let i = 0; i < n; i++) { host.undo(); out.push(read()); }
		for (let i = 0; i < n; i++) { host.redo(); out.push(read()); }
		return out;
	};
	return { b, h, host, draw, read, walk };
}

describe("BoardInkHistory: one ink step per gesture, ordered against the board's own history", () => {
	it("card move, ink A <100 ms later, ink B, ink C: undos take C, B, A, card; redos card, A, B, C", () => {
		const r = rig();
		r.b.moveCard(5);
		r.draw("A");
		r.draw("B");
		r.draw("C");
		r.b.land();
		expect(r.walk(4)).toEqual(["AB|card5", "A|card5", "-|card5", "-|card0", "-|card5", "A|card5", "AB|card5", "ABC|card5"]);
		expect(r.b.history.data.length).toBe(2);
	});

	it("ink A, card move, ink B: undos take B, card, A; redos A, card, B", () => {
		const r = rig();
		r.draw("A");
		r.b.moveCard(7);
		r.b.land();
		r.draw("B");
		expect(r.walk(3)).toEqual(["A|card7", "A|card0", "-|card0", "A|card0", "A|card7", "AB|card7"]);
	});

	it("at the board's 100-entry cap a card move after ink still undoes first", () => {
		const r = rig();
		for (let i = 1; i <= 120; i++) { r.b.moveCard(i); r.b.land(); }
		expect(r.b.history.current).toBe(98);
		r.draw("A");
		r.b.moveCard(500);
		r.b.land();
		expect(r.b.history.current).toBe(98);
		r.host.undo();
		expect(r.read()).toBe("A|card120");
		r.host.undo();
		expect(r.read()).toBe("-|card120");
	});

	it("ink A, then 120 card moves push A's entry out of the cap: undo takes every card move left first, ink A last; redo gives A back first", () => {
		const r = rig();
		const stamped = r.b.history.data[0];
		r.draw("A");
		for (let i = 1; i <= 120; i++) { r.b.moveCard(i); r.b.land(); }
		expect(r.b.history.data.includes(stamped)).toBe(false);
		expect(r.b.history.data.length).toBe(99);
		for (let i = 0; i < 98; i++) r.host.undo();
		expect(r.read()).toBe("A|card22");
		r.host.undo();
		expect(r.read()).toBe("-|card22");
		r.host.undo();
		expect(r.read()).toBe("-|card22");
		r.host.redo();
		expect(r.read()).toBe("A|card22");
		r.host.redo();
		expect(r.read()).toBe("A|card23");
	});

	it("card move, ink A, then the board replaces its current entry (an image card settles its size): undo takes A first", () => {
		const r = rig();
		r.b.moveCard(3);
		r.b.land();
		r.draw("A");
		const stamped = r.b.history.data[1];
		r.b.overrideHistory();
		expect(r.b.history.data[1]).not.toBe(stamped);
		expect(r.walk(2)).toEqual(["-|card3", "-|card0", "-|card3", "A|card3"]);
	});

	it("ink A, undo it, then a card move: the move drops ink redo; undo the move, redo brings the move back, not A", () => {
		const r = rig();
		r.draw("A");
		r.host.undo();
		expect(r.read()).toBe("-|card0");
		r.b.moveCard(4);
		r.b.land();
		r.host.undo();
		expect(r.read()).toBe("-|card0");
		r.host.redo();
		expect(r.read()).toBe("-|card4");
		r.host.redo();
		expect(r.read()).toBe("-|card4");
		expect(r.h.depth).toEqual({ done: 0, undone: 0 });
	});

	it("ink A, then a card move whose push is still pending: undo takes the card move first", () => {
		const r = rig();
		r.draw("A");
		r.b.moveCard(6);
		r.host.undo();
		expect(r.read()).toBe("A|card0");
		r.host.undo();
		expect(r.read()).toBe("-|card0");
	});

	it("card move, ink A, undo A, then the board replaces its current entry: redo still gives A back", () => {
		const r = rig();
		r.b.moveCard(3);
		r.b.land();
		r.draw("A");
		r.host.undo();
		expect(r.read()).toBe("-|card3");
		const stamped = r.b.history.data[1];
		r.b.overrideHistory();
		expect(r.b.history.data[1]).not.toBe(stamped);
		r.host.redo();
		expect(r.read()).toBe("A|card3");
		r.host.undo();
		expect(r.read()).toBe("-|card3");
		r.host.undo();
		expect(r.read()).toBe("-|card0");
	});

	it("a cap-gone ink undo at the board's first entry redoes at that same entry, before any board redo", () => {
		const r = rig();
		r.draw("A");
		for (let i = 1; i <= 120; i++) { r.b.moveCard(i); r.b.land(); }
		for (let i = 0; i < 98; i++) r.host.undo();
		expect(r.b.history.current).toBe(0);
		r.host.undo();
		expect(r.read()).toBe("-|card22");
		r.host.redo();
		expect(r.read()).toBe("A|card22");
		r.host.redo();
		expect(r.read()).toBe("A|card23");
	});

	it("undo a card move, draw A: board redo is cut (the card stays home) until the next board change", () => {
		const r = rig();
		r.b.moveCard(4);
		r.b.land();
		r.host.undo();
		expect(r.read()).toBe("-|card0");
		r.draw("A");
		r.host.redo();
		expect(r.read()).toBe("A|card0");
		r.host.undo();
		expect(r.read()).toBe("-|card0");
		r.host.redo();
		expect(r.read()).toBe("A|card0");
		r.host.redo();
		expect(r.read()).toBe("A|card0");
		r.b.moveCard(9);
		r.b.land();
		r.host.undo();
		expect(r.read()).toBe("A|card0");
		r.host.redo();
		expect(r.read()).toBe("A|card9");
	});

	it("unreadable board history: no wrap; the toolbar undoes and redoes ink alone", () => {
		const b = { history: undefined, undo: () => "board-undo", redo: () => "board-redo" };
		let ink: readonly InkStroke[] = [s("A")];
		const h = new BoardInkHistory(b, (x) => { ink = x; }, () => ink);
		expect(h.wrap()).toBe(false);
		expect(b.undo()).toBe("board-undo");
		h.record([], [s("A")]);
		h.toolbar("undo");
		expect(ink).toEqual([]);
		h.toolbar("redo");
		expect(ink.map((x) => x.id)).toEqual(["A"]);
	});

	it("unwrap puts the board's undo and redo and its history's push and replace back; clear drops both stacks", () => {
		const b = board();
		const ownUndo = b.undo;
		const own = (k: string) => Object.prototype.hasOwnProperty.call(b.history, k);
		const h = new BoardInkHistory(b, () => undefined, () => []);
		expect(h.wrap()).toBe(true);
		expect(b.undo).not.toBe(ownUndo);
		expect([own("push"), own("replace")]).toEqual([true, true]);
		h.record([], [s("A")]);
		h.clear();
		expect(h.depth).toEqual({ done: 0, undone: 0 });
		h.unwrap();
		expect(b.undo).toBe(ownUndo);
		expect([own("push"), own("replace")]).toEqual([false, false]);
		expect(b.history.push).toBe(History.prototype.push);
	});

	it("undo and redo change the list as it stands: a stroke drawn since in another pane stays, and an erased stroke goes back in its place", () => {
		const b = board();
		let ink: readonly InkStroke[] = [s("A"), s("B"), s("C")];
		const h = new BoardInkHistory(b, (x) => { ink = x; }, () => ink);
		expect(h.wrap()).toBe(true);
		const before = ink;
		ink = [s("A"), s("B1"), s("B2"), s("C")];
		h.record(before, ink);
		ink = [...ink, s("D")];
		b.undo();
		expect(ink.map((x) => x.id), "undo of the erase").toEqual(["A", "B", "C", "D"]);
		b.redo();
		expect(ink.map((x) => x.id), "redo of the erase").toEqual(["A", "B1", "B2", "C", "D"]);
	});
});

function timedRig() {
	const history = new History(100);
	let card = 0;
	let pending: unknown = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const run = () => {
		if (timer !== null) { clearTimeout(timer); timer = null; }
		if (pending !== null) { history.push(pending); pending = null; }
	};
	const b = {
		history,
		requestPushHistory: { run },
		undo() { if (history.canUndo()) card = (history.undo() as { card: number }).card; },
		redo() { if (history.canRedo()) card = (history.redo() as { card: number }).card; },
		moveCard(to: number) {
			card = to;
			pending = { card };
			if (timer !== null) clearTimeout(timer);
			timer = setTimeout(run, 250);
		},
	};
	history.push({ card: 0 });
	let ink: readonly InkStroke[] = [];
	const h = new BoardInkHistory(b, (strokes) => { ink = strokes; }, () => ink);
	expect(h.wrap()).toBe(true);
	const draw = (id: string) => { const before = ink; ink = [...ink, s(id)]; h.record(before, ink); };
	const read = () => `${ink.map((x) => x.id).join("") || "-"}|card${card}`;
	return { b, h, draw, read };
}

describe("BoardInkHistory: an undo or redo pressed inside the board's 250 ms push window", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("draw A, move a card, undo at 100 ms: the card goes home and A stays; the next undo takes A", () => {
		const r = timedRig();
		r.draw("A");
		r.b.moveCard(6);
		vi.advanceTimersByTime(100);
		r.b.undo();
		expect(r.read()).toBe("A|card0");
		vi.advanceTimersByTime(400);
		r.b.undo();
		expect(r.read()).toBe("-|card0");
		r.b.redo();
		expect(r.read()).toBe("A|card0");
		r.b.redo();
		expect(r.read()).toBe("A|card6");
		expect(r.b.history.data.length).toBe(2);
	});

	it("draw A, undo A, move a card, redo at 100 ms: the move is a new action, so A does not come back", () => {
		const r = timedRig();
		r.draw("A");
		r.b.undo();
		expect(r.read()).toBe("-|card0");
		r.b.moveCard(2);
		vi.advanceTimersByTime(100);
		r.b.redo();
		expect(r.read()).toBe("-|card2");
		vi.advanceTimersByTime(400);
		r.b.redo();
		expect(r.read()).toBe("-|card2");
		expect(r.h.depth).toEqual({ done: 0, undone: 0 });
	});

	it("draw A, move a card, undo at 300 ms: the card goes home and A stays", () => {
		const r = timedRig();
		r.draw("A");
		r.b.moveCard(6);
		vi.advanceTimersByTime(300);
		r.b.undo();
		expect(r.read()).toBe("A|card0");
	});
});
