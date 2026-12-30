import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InkOverlayPlugin } from "./InkOverlay";
import { contactBegins, contactEnds, heightsChanged, holdRow, inkWentAhead, rowHeld, rowsCanGrow, rowShift, rowToCome } from "./PageUnderPen";

const ROW = 20, ROWS = 12;

function note(k = 1, at = 0) {
	let state = EditorState.create({ doc: Array.from({ length: ROWS }, (_, i) => `row ${i + 1}`).join("\n") });
	let painted = Array<number>(ROWS).fill(ROW), told = Array<number>(ROWS).fill(ROW), drawnFrom = 1;
	const over = (heights: number[], n: number) => heights.slice(0, n - 1).reduce((a, b) => a + b, 0);
	const els = new Map<number, Element>(), pan = { x: 0, y: 0 }, scroller = { scrollLeft: 0, scrollTop: 0, clientHeight: 600 }, zero = () => at + pan.y - scroller.scrollTop * k;
	const rows = () => Array.from({ length: state.doc.lines - drawnFrom + 1 }, (_, i) => element(drawnFrom + i));
	function element(n: number): Element {
		if (!els.has(n)) els.set(n, {
			get isConnected() { return n >= drawnFrom && n <= state.doc.lines; }, classList: { contains: () => false }, n,
			getBoundingClientRect: () => { const top = zero() + over(painted, n) * k, height = painted[n - 1]! * k; return { top, height, bottom: top + height }; },
			get nextElementSibling() { return n < state.doc.lines ? element(n + 1) : null; }, get previousElementSibling() { return n > drawnFrom ? element(n - 1) : null; },
		} as unknown as Element);
		return els.get(n)!;
	}
	const o = {
		router: { rect: { left: 0, top: 0, width: 800, height: 600 } }, pinchScaleNow: k, pinchPreview: null, cssScale: k, fontZoom: 1, scale: k, syncCamera: vi.fn(),
		filePath: () => "Pen/rows.md", lastPath: "Pen/rows.md", container: { getBoundingClientRect: () => ({ top: -scroller.scrollTop * k }) }, viewportPan: pan, setViewportScroll: (_: number, to: number) => { scroller.scrollTop = to; }, writeViewportPan: () => {}, inkPaintAwaitsMeasure: true,
		view: {
			scaleY: k, get documentTop() { return zero(); }, scrollDOM: scroller, requestMeasure: () => {}, elementAtHeight: () => null,
			contentDOM: { get children() { return rows(); }, get firstElementChild() { return rows()[0] ?? null; } },
			get state() { return state; },
			posAtDOM: vi.fn((el: { n: number }) => state.doc.line(el.n).from),
			lineBlockAt: (pos: number) => { const n = state.doc.lineAt(pos).number, top = over(told, n) * k; return { from: state.doc.line(n).from, top, bottom: top + told[n - 1]! * k }; },
		},
	};
	const plugin = o as unknown as InkOverlayPlugin;
	rowsCanGrow(plugin, 3000);
	return {
		o, plugin,
		down: (n: number, by = ROW / 2) => contactBegins(plugin, at + (over(painted, n) + by) * k),
		high(n: number, height: number, list = height) { painted[n - 1] = height; told[n - 1] = list; heightsChanged(plugin, { geometryChanged: true, transactions: [] } as unknown as ViewUpdate); },
		guess(n: number, height: number) { told[n - 1] = height; },
		undraw(before: number) { drawnFrom = before; },
		text(spec: TransactionSpec, high?: number[]) {
			const tr = state.update(spec);
			state = tr.state;
			painted = high ?? Array<number>(state.doc.lines).fill(ROW);
			told = painted.slice();
			heightsChanged(plugin, { geometryChanged: true, docChanged: true, changes: tr.changes, startState: tr.startState, state, transactions: [tr] } as unknown as ViewUpdate);
		},
		hold: (n: number) => { holdRow(plugin, { pos: state.doc.line(n).from, foot: false, el: element(n), nth: 0 }, 3000); },
		top: (n: number) => element(n).getBoundingClientRect().top,
		from: (n: number) => state.doc.line(n).from,
		length: () => state.doc.length,
		up(owed = 0, reframe = 1) { const by = rowShift(plugin, owed, reframe); contactEnds(plugin); return Math.round(by * 1000) / 1000; },
	};
}

afterEach(() => { vi.restoreAllMocks(); });

describe("a stroke goes with the row it was begun on", () => {
	it.each([1, 0.1, 1.5])("rows over it get higher, at zoom %d: as far as they grew", (k) => {
		const n = note(k, 37);
		n.down(8);
		n.high(2, ROW + 9); n.high(5, ROW + 31);
		expect(n.up()).toBe(40);
	});

	it("rows over it get lower", () => {
		const n = note();
		n.down(8); n.high(2, 5);
		expect(n.up()).toBe(-15);
	});

	it("its own row and rows under it get higher: it stays", () => {
		const n = note();
		n.down(8); n.high(8, 90); n.high(9, 90);
		expect(n.up()).toBe(0);
	});

	it.each<[string, (n: ReturnType<typeof note>) => TransactionSpec]>([
		["a row comes in under it", (n) => ({ changes: { from: n.from(9), insert: "a row of a sync\n" } })],
		["a word is typed at its beginning", (n) => ({ changes: { from: n.from(8), insert: "so " } })],
	])("rows over it get higher, and %s: as far as they grew", (_, spec) => {
		const n = note();
		n.down(8);
		n.text(spec(n), [ROW, ROW + 40, ...Array<number>(ROWS - 1).fill(ROW)]);
		expect(n.up()).toBe(40);
	});

	it("under the last row, which gets higher itself: as far as the text's end went", () => {
		const n = note();
		n.down(ROWS, 3 * ROW); n.high(ROWS, ROW + 34); n.high(1, ROW + 6);
		expect(n.up()).toBe(40);
	});

	it("the note's stored frame is another at the lift: the row's place at the landing is told in it", () => {
		const n = note();
		n.down(8);
		n.o.scale = 1 / 1.125;
		n.high(2, ROW + 16);
		expect(n.up(0, 1.125)).toBe(18);
	});
});

describe("painted is compared with painted, and the list with the list", () => {
	it("the row is not drawn any more at the lift: the list's own error is not in it", () => {
		const n = note();
		n.guess(3, 100);
		n.down(8);
		n.high(2, ROW + 40);
		n.undraw(10);
		expect(n.up()).toBe(40);
	});

	it("the list learns a row's painted height late: nothing went anywhere", () => {
		const n = note();
		n.guess(3, 100);
		n.down(8);
		n.high(3, ROW);
		expect(n.up()).toBe(0);
	});
});

describe("the row with the note's id counts once", () => {
	const ID = "handwriting-page-id: an-id\n";
	it.each([[1, 8, ID], [3, 8, `---\n${ID}---\n`], [3, 1, `---\n${ID}---\n`]])("it is in this text, %d rows, the pen on row %d: as far as the row under the pen went, not that and the move of the ink", (rows, on, insert) => {
		const n = note();
		n.down(on);
		n.text({ changes: { from: 0, insert } });
		expect(n.up(rows * ROW)).toBe(rows * ROW);
	});

	it("it comes in between the properties the note has, and rows over the pen get higher too", () => {
		const n = note();
		n.text({ changes: { from: 0, insert: "---\ntitle: a\n---\n" } });
		n.down(8);
		n.text({ changes: { from: n.from(3), insert: ID } }, [ROW, ROW + 9, ...Array<number>(ROWS + 2).fill(ROW)]);
		expect(n.up(ROW)).toBe(ROW + 9);
	});

	it("under the last row, which gets higher itself", () => {
		const n = note();
		n.down(ROWS, 3 * ROW);
		n.text({ changes: { from: 0, insert: ID } }, [...Array<number>(ROWS).fill(ROW), ROW + 6]);
		expect(n.up(ROW)).toBe(ROW + 6);
	});

	it("it is still to come into this text at the lift: the move of the ink, and what the rows grew", () => {
		const n = note();
		n.down(8);
		inkWentAhead(n.plugin, ROW, "an-id");
		n.high(2, ROW + 40);
		expect(n.up(ROW)).toBe(ROW + 40);
	});

	it("it comes into this text after the ink was moved for it, before the lift", () => {
		const n = note();
		n.down(8);
		inkWentAhead(n.plugin, ROW, "an-id");
		expect(rowToCome(n.plugin)).toBe("an-id");
		rowToCome(n.plugin, true);
		n.text({ changes: { from: 0, insert: ID } });
		expect(rowToCome(n.plugin)).toBeUndefined();
		expect(n.up(ROW)).toBe(ROW);
	});
});

describe("the row held on the glass, after the lift", () => {
	it.each([1, 0.1])("the row with the note's id comes in over it, then rows over it get higher, at zoom %d: it stands where it stood, and is held", async (k) => {
		const n = note(k, 37), stood = n.top(8);
		n.hold(8);
		n.text({ changes: { from: 0, insert: "---\nhandwriting-page-id: an-id\n---\n" } });
		await Promise.resolve();
		expect([rowHeld(n.plugin), Math.abs(n.top(11) - stood) <= 0.5], "after the id").toEqual([true, true]);
		n.high(2, ROW + 90);
		await Promise.resolve();
		expect([rowHeld(n.plugin), Math.abs(n.top(11) - stood) <= 0.5], "after the growth").toEqual([true, true]);
	});

	it("somebody types: it is let go, over it and under it", () => {
		for (const row of [3, 11]) {
			const n = note();
			n.hold(8);
			n.text({ changes: { from: n.from(row), insert: "so " } });
			expect(rowHeld(n.plugin), `typed on row ${row}`).toBe(false);
		}
	});
});

describe("only while rows can grow by themselves, asked as the pen comes down", () => {
	function after(down: number, grows: number) {
		let now = 1000;
		vi.spyOn(performance, "now").mockImplementation(() => now);
		const n = note();
		now += down; n.down(8);
		now = 1000 + grows; n.high(2, ROW + 40);
		return n;
	}
	it("begun within the three seconds and lifted long after them: it goes with its row", () => {
		expect(after(2900, 9000).up()).toBe(40);
	});

	it.each([3000, 60_000])("begun %d ms after the zoom: no row is asked for, and the line stays as it is", (down) => {
		const n = after(down, down + 100);
		expect(n.up()).toBe(0);
		expect([n.o.view.posAtDOM.mock.calls.length, n.o.syncCamera.mock.calls.length]).toEqual([0, 0]);
		n.down(8); n.high(3, 90);
		expect(n.up(26)).toBe(26);
	});

	it("a second line within the time goes with its row too, and another zoom begins the time anew", () => {
		const n = after(100, 200);
		expect(n.up()).toBe(40);
		n.down(9); n.high(3, ROW + 7);
		expect(n.up()).toBe(7);
		vi.spyOn(performance, "now").mockImplementation(() => 9000);
		n.down(8); n.high(4, 90);
		expect(n.up()).toBe(0);
		rowsCanGrow(n.plugin, 3000);
		n.down(8); n.high(5, ROW + 9);
		expect(n.up()).toBe(9);
	});

	it("not in another note that came into the pane since", () => {
		const n = note();
		n.o.lastPath = "Pen/another.md";
		n.down(8); n.high(2, 90);
		expect(n.up()).toBe(0);
		expect(n.o.view.posAtDOM).not.toHaveBeenCalled();
	});
});

describe("as it is, where nobody can tell the row's way", () => {
	const OWED = 26;
	it("no height and no text changed: not a hair, and the camera is not asked", () => {
		const n = note(0.1, 0.3);
		n.down(8);
		expect(n.up()).toBe(0);
		expect(n.o.syncCamera).not.toHaveBeenCalled();
		n.down(8);
		expect(n.up(OWED)).toBe(OWED);
	});

	it("less than a px of the note", () => {
		const n = note();
		n.down(8); n.high(2, ROW + 0.9);
		expect(n.up()).toBe(0);
		expect(n.o.syncCamera).not.toHaveBeenCalled();
	});

	it.each<[string, (n: ReturnType<typeof note>) => void]>([
		["the row was taken out of the text", (n) => n.text({ changes: { from: n.from(8), to: n.from(9) } })],
		["the row and those around it were", (n) => n.text({ changes: { from: n.from(5), to: n.from(10) } })],
		["rows of a sync came in over it", (n) => n.text({ changes: { from: 0, insert: "one\ntwo\n" } })],
		["a row came in right over it", (n) => n.text({ changes: { from: n.from(8), insert: "one\n" } })],
		["rows over it got higher, and a word over it is another", (n) => { n.high(2, 90); n.text({ changes: { from: n.from(3), to: n.from(3) + 3, insert: "raw" } }, [ROW, 90, ...Array<number>(ROWS - 2).fill(ROW)]); }],
		["the row with the note's id came in, and a row of a sync with it", (n) => n.text({ changes: { from: 0, insert: "handwriting-page-id: an-id\none\n" } })],
		["the whole text was put in anew", (n) => n.text({ changes: { from: 0, to: n.length(), insert: "all of it\nis another\ntext now" } })],
		["another note is in the pane", (n) => { n.high(2, 90); n.o.filePath = () => "Pen/another.md"; }],
		["the page has another zoom", (n) => { n.high(2, 90); n.o.pinchScaleNow = 0.5; }],
	])("%s", (_, happens) => {
		const n = note();
		n.down(8); happens(n);
		expect(n.up(OWED)).toBe(OWED);
	});

	it("under the last row, and a row of a sync came in", () => {
		const n = note();
		n.down(ROWS, 3 * ROW); n.text({ changes: { from: n.length(), insert: "\none" } });
		expect(n.up(OWED)).toBe(OWED);
	});

	it("over the first row", () => {
		const n = note(1, 100);
		n.down(1, -30); n.high(1, 90);
		expect(n.up()).toBe(0);
	});

	it("the editor refuses to answer: the stroke is kept all the same", () => {
		const said = vi.spyOn(console, "error").mockImplementation(() => {});
		const n = note();
		n.down(8); n.high(2, 90);
		n.o.view.lineBlockAt = () => { throw new RangeError("no such place"); };
		expect(n.up(OWED)).toBe(OWED);
		expect(said).toHaveBeenCalled();
		n.down(8); n.high(3, 90);
		expect(n.up()).toBe(0);
	});
});
