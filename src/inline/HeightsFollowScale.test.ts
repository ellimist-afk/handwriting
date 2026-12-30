import { readFileSync } from "node:fs";
import type { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { drawBothSides, heightsFollowScale, heightsKept, heightsKnown, leaveHeights } from "./HeightsFollowScale";
import { clearScrollProbe, formatScrollProbe } from "./ScrollProbe";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
const LOOSE = (): boolean => true;

const ROW = 24, two = (left: Any, right: Any): Any => ({ length: left.length + 1 + right.length, height: left.height + right.height, outdated: false, left, right, size: 2 });
function editor(scale: number, over: Any = {}) {
	const state: Any = {
		scaleY: scale, drawn: 0, renewed: 0,
		heightMap: two(two({ length: 30, height: (ROW + 6) * scale, flags: 0, deco: null, spaceAbove: 6 * scale, collapsed: 0, widgetHeight: 0, breaks: 0 }, { length: 9, height: 40 * scale, flags: 0, deco: null, spaceAbove: 0, collapsed: 0, widgetHeight: 40 * scale, breaks: 0 }),
			two({ length: 12, height: 533.33 * scale, flags: 0, deco: {}, spaceAbove: 8 * scale }, { length: 6000, height: 200 * ROW * scale, flags: 0 })),
		updateScaler() { return 0; },
		updateViewportLines() { this.renewed++; this.drawn = this.heightMap.height; },
		...over,
	};
	state.drawn = state.heightMap?.height;
	return { state, view: { viewState: state, defaultLineHeight: ROW * scale } as unknown as EditorView };
}
const inPage = (state: Any): number[] => {
	const all = (n: Any): number[] => [n.height, n.widgetHeight ?? 0, n.spaceAbove ?? 0, ...(n.left ? [...all(n.left), ...all(n.right)] : [])];
	return all(state.heightMap).map((h) => Math.round(h / state.scaleY * 1e6) / 1e6);
};
const plain = (state: Any): boolean => { const f = Object.getOwnPropertyDescriptor(state, "scaleY")!; return f.writable === true && f.enumerable === true && f.configurable === true && !f.get; };

describe("the editor's kept heights at a new scale", () => {
	afterEach(() => { setDiagnosticsEnabled(false); clearScrollProbe(); });

	it.each([[1.012, 1], [1, 0.988], [1, 1.012], [0.134, 0.107], [0.105, 0.145]])("from %s to %s they are the same px of the page, and so are the drawn lines' places", (from, to) => {
		const { state, view } = editor(from), before = inPage(state);
		heightsFollowScale(view, LOOSE);
		expect([state.scaleY, inPage(state)], "nothing moves until the editor takes the scale").toEqual([from, before]);
		state.scaleY = to;
		expect(inPage(state)).toEqual(before);
		expect([state.scaleY, state.drawn, state.renewed]).toEqual([to, state.heightMap.height, 1]);
		expect(plain(state), "the editor's field is a plain one again").toBe(true);
		state.scaleY = to * 1.001;
		expect(state.renewed, "once").toBe(1);
	});

	it("a page painted at three zooms before the editor takes one moves by the first scale and the last", () => {
		const { state, view } = editor(1.012), before = inPage(state);
		for (let i = 0; i < 3; i++) heightsFollowScale(view, LOOSE);
		state.scaleY = 0.99;
		expect(inPage(state)).toEqual(before);
		expect(state.renewed).toBe(1);
	});

	it("the watch taken off leaves the plain field, and the next scale moves nothing", () => {
		const { state, view } = editor(1.012), was = state.heightMap.height;
		heightsFollowScale(view, LOOSE); leaveHeights(view);
		expect([state.scaleY, plain(state)]).toEqual([1.012, true]);
		state.scaleY = 1;
		expect([state.heightMap.height, state.renewed]).toEqual([was, 0]);
		leaveHeights(view);
		expect(state.scaleY).toBe(1);
	});

	it("an editor built otherwise goes on as without it, nothing half done and nothing thrown, and the trace says so once", () => {
		clearScrollProbe();
		setDiagnosticsEnabled(true);
		const odd: [string, Any][] = [
			["no height in one line", { heightMap: two({ height: 24 }, two({ height: 24 }, {})) }],
			["a text for a height", { heightMap: two({ height: 24 }, { height: "24" }) }],
			["a widget's height that is none", { heightMap: two({ height: 24 }, { height: 24, widgetHeight: NaN }) }],
			["half a branch", { heightMap: { height: 24, left: { height: 24 } } }],
			["no map", { heightMap: undefined }],
			["no way to renew the lines", { updateViewportLines: undefined }],
			["one that throws", { updateScaler() { throw new Error("no"); } }],
		];
		for (const [what, over] of odd) {
			const { state, view } = editor(1.012, over), was = JSON.stringify(state.heightMap);
			heightsFollowScale(view, LOOSE);
			expect(() => { state.scaleY = 1; }, what).not.toThrow();
			expect(state.scaleY, what).toBe(1);
			if (what !== "one that throws") expect(JSON.stringify(state.heightMap), what).toBe(was);
		}
		for (const state of [{ get scaleY() { return 1; } }, Object.freeze({ scaleY: 1 }), { scaleY: "1" }, {}, undefined]) expect(() => { heightsFollowScale({ viewState: state } as unknown as EditorView, LOOSE); }).not.toThrow();
		expect(formatScrollProbe().split("\n").filter((l) => l.includes("heights do not follow its scale"))).toHaveLength(1);
	});

	it("the npm build takes its scale in one write, after it chose the line it keeps in place and before it reads a row", () => {
		const dist = readFileSync("node_modules/@codemirror/view/dist/index.js", "utf8").replace(/\r\n/g, "\n"), from = dist.indexOf("class ViewState {"), measure = dist.slice(dist.indexOf("\n    measure(view) {", from), dist.indexOf("\n    get visibleTop()", from));
		expect(measure.match(/this\.scaleY = /g), "one write").toHaveLength(1);
		expect(measure.indexOf("this.scaleY = scaleY;")).toBeGreaterThan(0);
		expect(measure.indexOf("this.scaleY = scaleY;")).toBeLessThan(measure.indexOf("measureVisibleLineHeights("));
		const loop = dist.slice(dist.indexOf("\n    measure(flush = true) {"));
		expect(loop.indexOf("this.viewState.scrollAnchorAt(scrollTop)")).toBeLessThan(loop.indexOf("this.viewState.measure(this)"));
		for (const own of ["    updateScaler() {", "    updateViewportLines() {"]) expect(dist.slice(from).includes(own), own).toBe(true);
		const asked = measure.indexOf("refresh = lineHeight > 0 && oracle.refresh(whiteSpace, lineHeight, charWidth, textHeight,");
		expect(asked, "it asks its row of text after that write").toBeGreaterThan(measure.indexOf("this.scaleY = scaleY;"));
		expect(asked, "and before it reads a height or makes its list anew").toBeLessThan(measure.indexOf("this.heightMap = (refresh ?"));
		const row = dist.slice(dist.indexOf("class HeightOracle {"), dist.indexOf("class MeasuredHeights {"));
		for (const own of ["let changed = Math.round(lineHeight) != Math.round(this.lineHeight) || this.lineWrapping != lineWrapping;", "this.lineHeight = lineHeight;", "return changed;"]) expect(row.includes(own), own).toBe(true);
		for (const own of ["super(length, height, null);", "constructor(length) { super(length, 0); }", "this.deco = deco;"]) expect(dist.includes(own), `a gap alone has no deco: ${own}`).toBe(true);
		for (const own of ["else if (force || this.outdated)\n            this.setHeight(Math.max(this.widgetHeight, oracle.heightForLine(", "else if (force || this.outdated) {\n            this.setHeight(oracle.heightForGap(", "set outdated(value) {"]) expect(dist.includes(own), `what is outdated it guesses anew: ${own}`).toBe(true);
		expect(measure.indexOf("this.contentDOMWidth = domRect.width;"), "it has the text's width before it asks its row").toBeLessThan(asked);
		expect(measure.includes("this.heightMap = (refresh ? HeightMap.empty().applyChanges("), "a list made anew starts from an empty one").toBe(true);
		expect(dist.includes("    docViewUpdate(view) {\n        if (this.layer.updateOnDocViewUpdate !== false)\n            view.requestMeasure(this.measureReq);"), "the caret is measured and drawn anew by that call, and that is all it does").toBe(true);
		for (const own of ["\n    getViewport(bias, scrollTarget) {", "\n    viewportIsAppropriate({ from, to }, bias = 0) {", "let marginTop = 0.5 - Math.max(-0.5, Math.min(0.5, bias / 1000 ", "Math.min(-bias, 250 ", "Math.min(bias, 250 "]) expect(dist.split(own).length, own).toBe(2);
		for (const own of ["!this.viewportIsAppropriate(this.viewport, bias)", "this.viewport = this.getViewport(bias, this.scrollTarget);"]) expect(measure.split(own).length, own).toBe(2);
	});
});

const px = (h: number): number => Math.round(h * 64) / 64;
type Line = { high: number; widget?: number; guess?: number; rows?: number; letters?: number; folded?: number };
function measured(lines: Line[], gap: number | number[] = 0, over: Any = {}, throws = (now: number, was: number): boolean => Math.round(now) !== Math.round(was)) {
	const leaf = ({ high, widget = 0, guess, rows = 1, letters = 9, folded = 0 }: Line): Any => ({ length: letters, height: high, rows, outdated: false, deco: guess === undefined ? null : { widget: { estimatedHeight: guess } }, collapsed: folded, widgetHeight: widget, breaks: 0 });
	const leaves = [...lines.map(leaf), ...[gap].flat().filter(Boolean).map((rows): Any => ({ length: 40 * rows, height: rows * ROW, rows, outdated: false }))], list = (of: Any[]): Any => (of.length === 1 ? of[0] : two(list(of.slice(0, of.length >> 1)), list(of.slice(of.length >> 1))));
	const { state, view } = editor(1, { heightMap: list(leaves), contentDOMWidth: 700, viewports: [{ from: 0, to: 9 }], heightOracle: { lineHeight: ROW, lineWrapping: true,
		refresh(this: Any, wraps: boolean, high: number) { const anew = throws(high, this.lineHeight) || wraps !== this.lineWrapping; this.lineHeight = high; this.lineWrapping = wraps; return anew; } }, ...over });
	const pane = { width: 700 };
	Object.assign(view, { docView: { minWidth: 700 }, contentDOM: { get offsetWidth() { return pane.width; } } });
	if (!over.contentDOMWidth) { state.contentDOMWidth = 0; const hook = (heightsKnown as Any)?.create(view); state.contentDOMWidth = 700; hook?.update({ docChanged: false }); }
	const own = state.heightOracle?.refresh, sum = (n: Any): number => (n.left ? (n.height = sum(n.left) + sum(n.right)) : n.height);
	const takes = (to: number, o: Parameters<typeof asks>[0] = {}): boolean => {
		heightsFollowScale(view, LOOSE);
		state.scaleY = to;
		return asks(o);
	};
	const asks = ({ row = ROW, wraps = true, reads = {}, width = 700 }: { row?: number; wraps?: boolean; reads?: Record<number, number>; width?: number } = {}): boolean => {
		pane.width = width; state.contentDOMWidth = width * state.scaleY;
		const anew = state.heightOracle.refresh(wraps, px(row * state.scaleY));
		if (anew) { leaves.forEach((n, i) => { leaves[i] = { ...n, outdated: false }; }); state.heightMap = list(leaves); }
		for (const n of leaves) if (n.outdated) { n.height = n.rows * state.heightOracle.lineHeight; n.outdated = false; }
		for (const [i, high] of Object.entries(reads)) leaves[+i].height = px(high * state.scaleY);
		sum(state.heightMap);
		return anew;
	};
	return { state, view, takes, asks, own, leaves, page: (): number[] => leaves.map((n) => n.height / state.scaleY) };
}

describe("a step of the zoom at which the editor throws its heights away", () => {
	const LINES: Line[] = [{ high: ROW }, { high: 284, widget: 100 }, { high: 5 * ROW }, { high: 38.4 }, { high: 131.5, guess: 100 }], TRUE = [ROW, 284, 5 * ROW, 38.4, 131.5];
	const near = (all: number[], digits = 6) => all.map((v) => expect.closeTo(v, digits)), AT = px(ROW * 1.87) / 1.87;

	it.each([1.87, 1.52, 0.76, 0.1, 0.02, 8])("from 100 percent to %s: it keeps them, each as many px of the page as before, and what stands as rows of text is as high as they are now", (to) => {
		const { state, view, takes, own, page } = measured(LINES, 200), row = px(ROW * to) / to;
		expect(takes(to), "thrown away").toBe(false);
		expect(page()).toEqual(near([row, 284, 5 * row, 38.4, 131.5, 200 * row]));
		expect([state.heightMap.height, state.drawn], "the sum of them, and the copy of the drawn lines' places, made before the editor guesses its gap").toEqual(near([200 * row, 200 * ROW].map((gap) => (284 + 38.4 + 131.5 + 6 * row + gap) * to)));
		expect([state.heightOracle.refresh === own, (view as Any).docView.minWidth, plain(state)], "asked once, the widest line anew, and the editor's own again").toEqual([true, 0, true]);
	});

	it("ten turns out and in with every line read out there, to the 64th of a px of the screen it is painted in: at 100 percent each is as high as at the start", () => {
		const { takes, page } = measured(LINES), all = Object.fromEntries(TRUE.map((h, i) => [i, h]));
		for (let i = 0; i < 10; i++) for (const to of [0.5, 0.1, 0.02, 0.33, 1, 1.87, 4, 1]) expect(takes(to, to < 1 ? { reads: all } : {})).toBe(false);
		expect(page()).toEqual(near(TRUE));
	});

	it("read for the first time at 10 percent, lines of one row and of five are whole rows at 100, and the others off by a 64th of a px of the screen out there", () => {
		const { takes, page } = measured([{ high: 100, widget: 100 }, { high: 100, widget: 100 }, { high: 100, widget: 100 }]);
		takes(0.1, { reads: { 0: ROW, 1: 5 * ROW, 2: 284 } });
		takes(1);
		expect(page()).toEqual([ROW, 5 * ROW, expect.closeTo(284, 0)]);
	});

	it("a height nobody has read, the widget's own guess, never stands for one that was read, however near and however far out", () => {
		const { takes, page } = measured([{ high: 100, widget: 100 }, { high: 100, guess: 100 }]);
		expect([takes(0.5), page()], "a guess goes along as one").toEqual([false, [100, 100]]);
		takes(0.25, { reads: { 0: 103, 1: 97 } });
		takes(1);
		expect(page()).toEqual([103, 97]);
	});

	it("a line that is another height out there by more than lines of 1 px make is as high as it was read there", () => {
		const { takes, page } = measured([{ high: 284, widget: 100 }, { high: 131.5, guess: 100 }]);
		takes(0.5, { reads: { 0: 340, 1: 134.5 } });
		takes(1);
		expect(page(), "the first grew by 56 px, the second has three lines of 1 px that stay 1 px").toEqual([340, 131.5]);
	});

	it("a table of 40 rows with a line of 1 px over each and one under them, read at 100, 50 and 20 percent: at 100 it is as high as it was read there; a block opened far out is as high as it was read then", () => {
		const { takes, page } = measured([{ high: 1281, guess: 100 }, { high: 30, guess: 100 }]), table = (at: number): number => 1240 + 41 / at;
		takes(0.5, { reads: { 0: table(0.5) } });
		takes(0.2, { reads: { 0: table(0.2), 1: 270 } });
		takes(1);
		expect(page()).toEqual(near([1281, 270], 1));
	});

	it("a gap the editor made after a small step, of the row it had read then, beside one that was multiplied by it: at the next steps both are so many rows of now", () => {
		for (const [small, far] of [[1.012, 1.87], [0.312, 1]] as const) {
			const { state, takes, page, leaves } = measured([{ high: ROW }], [9000, 900]), row = (to: number): number => px(ROW * to) / to;
			if (small < 1) takes(0.3);
			expect(takes(small), "premise: a small step").toBe(false);
			leaves[2].height = 900 * state.heightOracle.lineHeight;
			expect([takes(far), page()], `${small}`).toEqual([false, near([1, 9000, 900].map((n) => n * row(far)))]);
			expect([takes(1), page()], `${small}, home`).toEqual([false, near([1, 9000, 900].map((n) => n * ROW))]);
		}
	});

	it("lines read at 10 percent and carried up by many small steps, at none of which the editor throws its heights away: at the first where it does they are so many rows of now", () => {
		const { state, takes, page } = measured([{ high: ROW }, { high: 5 * ROW }, { high: 284, widget: 100 }], 0, {}, (now, was) => Math.abs(now - was) > 0.3), kept = vi.spyOn(state, "updateViewportLines");
		takes(0.1, { reads: { 0: ROW, 1: 5 * ROW } });
		let at = 0.1, steps = 0;
		for (; at * ROW < 21; steps++) takes(at += 0.29 / ROW);
		expect([steps > 50, kept.mock.calls.length], "premise: multiplied, and nothing else, at each").toEqual([true, steps + 2]);
		expect([takes(1.87), page()]).toEqual([false, near([AT, 5 * AT, 284])]);
	});

	it("a small step, at which the editor keeps its heights by itself, multiplies them and does nothing else: rows too stay as they were read", () => {
		const { takes, page, own, state, view } = measured(LINES, 200);
		for (const to of [1.012, 1, 0.988]) expect([takes(to), page()]).toEqual([false, near([...TRUE, 200 * ROW], 9)]);
		expect([state.heightOracle.refresh === own, (view as Any).docView.minWidth]).toEqual([true, 700]);
	});

	const KNOWN: Line[] = [{ high: ROW }, { high: 284, widget: 100 }, { high: 5 * ROW, rows: 4 }, { high: 38.4 }, { high: 131.5, guess: 100 }, { high: 100, widget: 100 }];
	const known = (view: EditorView) => { const hook = (heightsKnown as Any)?.create(view); return (docChanged = false): void => { hook?.update({ docChanged }); }; };
	const draws = (state: Any, ...lines: number[]): void => { state.viewports = lines.map((i) => ({ from: 10 * i, to: 10 * i + 9 })); };
	afterEach(() => { vi.restoreAllMocks(); });

	it("letters made smaller while the note is far out, where the editor keeps what it does not draw as high as it was: thrown away at the next step, as ever, and kept from then on", () => {
		for (const far of [0.1, 0.35]) {
			const { view, takes, asks } = measured(KNOWN, 200), look = known(view), row = 22.5;
			look();
			expect(takes(far)).toBe(false); look();
			expect(asks({ row, reads: { 0: row } }), "premise: it keeps its list").toBe(false); look();
			expect([takes(1, { row }), takes(1.87, { row })], `at ${far}`).toEqual([true, false]);
		}
	});

	it("a pane made narrower, or narrower and wide again, before the zoom: with a picture or a table read before that and not since all is thrown away, as ever, and kept from then on", () => {
		for (const back of [false, true]) for (const lines of [[1, 4], [1], [4]]) {
			const { state, view, takes, asks } = measured(KNOWN, 200), look = known(view), width = back ? 700 : 400;
			look();
			asks({ width: 400 }); look();
			if (back) { asks(); look(); }
			vi.spyOn(performance, "now").mockReturnValue(performance.now() + 300); look();
			for (const i of [1, 4]) if (!lines.includes(i)) { draws(state, 0, i); look(); }
			draws(state, 0); look();
			expect([takes(1.87, { width }), takes(1, { width })], `not read since: ${lines.join(" and ")}`).toEqual([true, false]);
			vi.restoreAllMocks();
		}
	});

	it("a pane made narrower before the zoom, and its pictures and tables read since, as high as before: they stay, a paragraph read since too, and text nobody has read since the editor guesses anew", () => {
		const { state, view, takes, asks, page } = measured([...KNOWN, { high: 5 * ROW, rows: 4 }], 200), look = known(view);
		look();
		asks({ width: 400 }); look();
		vi.spyOn(performance, "now").mockReturnValue(performance.now() + 300);
		for (const i of [1, 4, 6]) { draws(state, 0, i); look(); }
		draws(state, 0); look();
		expect([takes(1.87, { width: 400 }), page()]).toEqual([false, near([AT, 284, 4 * AT, AT, 131.5, 100, 5 * AT, 200 * AT])]);
		look();
		expect([takes(1, { width: 400 }), page()], "and from then on it is kept").toEqual([false, near([ROW, 284, 4 * ROW, ROW, 131.5, 100, 5 * ROW, 200 * ROW])]);
	});

	it("the width another by the step itself, with pictures read before: thrown away", () => {
		const { view, takes } = measured(KNOWN, 200);
		known(view)();
		expect(takes(1.87, { width: 640 })).toBe(true);
	});

	it("the page's zoom a little beside the scale the editor has, which takes no new one for so little: no other letters and no other width", () => {
		for (const [at, beside] of [[1, 1.0045], [1.87, 1.8745], [0.1, 0.1045]] as const) {
			const { state, view, takes, asks } = measured(KNOWN, 200), look = known(view);
			look(); takes(at); look();
			state.contentDOMWidth = 700 * beside; look();
			state.heightOracle.lineHeight = px(ROW * beside); look();
			expect(takes(2.6), `${at}`).toBe(false);
			void asks;
		}
	});

	it("a pane whose edge is dragged for three seconds: its lines are looked at once, at the first update after it has come to rest or at the step, and while nothing changes never", () => {
		const { state, view, takes, asks } = measured(KNOWN, 200), look = known(view);
		let now = 1000, walks = 0;
		vi.spyOn(performance, "now").mockImplementation(() => now);
		const lines = state.heightMap;
		Object.defineProperty(state, "heightMap", { configurable: true, get: () => { walks++; return lines; } });
		look();
		for (let i = 0; i < 1000; i++) look(i % 2 === 0);
		expect(walks, "nothing changed").toBe(0);
		for (let i = 1; i <= 180; i++) { now += 16; state.contentDOMWidth = 700 - i; Object.assign(view.contentDOM, {}); Object.defineProperty(view.contentDOM, "offsetWidth", { configurable: true, value: 700 - i * 2 }); look(); look(); }
		expect(walks, "while it is dragged").toBe(0);
		now += 1000; look(); look();
		expect(walks, "come to rest").toBe(1);
		void takes; void asks;
	});

	it("an editor that was open before: nobody knows what its list was made for, so that is thrown away once; one that starts with it keeps all", () => {
		for (const open of [true, false]) {
			const { view, takes, asks } = measured(KNOWN, 200, open ? { contentDOMWidth: 700 } : {}), look = known(view);
			asks(); look();
			expect([takes(1.87), takes(1)], open ? "open before" : "from its start").toEqual([open, false]);
		}
	});

	it("a step whose heights it kept: right after it the editor draws its caret anew, once, and not while a word is composed; where all is thrown away that is the editor's own doing", async () => {
		for (const [compositionStarted, row, times] of [[false, ROW, 1], [true, ROW, 0], [false, 30, 0]] as const) {
			const { view, takes } = measured(LINES, 200), again = vi.fn();
			Object.assign(view, { compositionStarted, docViewUpdate: again });
			takes(1.87, { row });
			expect(again, "in the measure itself").not.toHaveBeenCalled();
			await Promise.resolve();
			expect(again, JSON.stringify({ compositionStarted, row })).toHaveBeenCalledTimes(times);
		}
	});

	it("a line so long that the editor leaves holes in it, drawn once: thrown away, as ever, for the holes are as high as they were; not for one shorter, a block as long, one with a folded section or a picture's data in it, or lines never drawn", () => {
		for (const [wraps, letters, more, thrown] of [[true, 60_000, {}, true], [true, 20_000, {}, true], [true, 19_999, {}, false], [true, 60_000, { guess: 100 }, false], [true, 60_000, { folded: 59_900 }, false], [true, 60_000, { folded: 59_990, widget: 100 }, false], [true, 60_000, { folded: 40_000 }, true], [false, 4_000, {}, true], [false, 3_999, {}, false]] as const) {
			const { state, takes } = measured([...LINES, { high: 80 * ROW, letters, ...more }], 2000);
			state.heightOracle.lineWrapping = wraps;
			expect(takes(1.87, { wraps }), `${letters} letters, ${JSON.stringify(more)}, ${wraps ? "wrapped" : "not wrapped"}`).toBe(thrown);
		}
		const dist = readFileSync("node_modules/@codemirror/view/dist/index.js", "utf8").replace(/\r\n/g, "\n");
		for (const own of ["let margin = wrapping ? 10000 ", " : 2000 ", ", halfMargin = margin >> 1, doubleMargin = margin << 1;", "if (line.length < doubleMargin || line.type != BlockType.Text)", "if (structure.total < doubleMargin)", "line.collapsed += length;", "this.updateLineGaps(this.ensureLineGaps(refresh ? [] : this.lineGaps, view));"]) expect(dist.split(own).length, own).toBe(2);
	});

	it("a note without a loose picture: the editor asks its row by its own way, throws all away and multiplies nothing; a step too small for that multiplies, and that is all", () => {
		const { state, view, own, page } = measured(LINES, 200), renewed = state.renewed, again = vi.fn();
		Object.assign(view, { docViewUpdate: again });
		const step = (to: number): boolean => { heightsFollowScale(view, () => false); state.scaleY = to; expect(state.heightOracle.refresh === own, `${to}: its own way`).toBe(true); return state.heightOracle.refresh(true, px(ROW * to)); };
		expect([step(1.012), page(), state.renewed - renewed], "a small one").toEqual([false, near([...TRUE, 200 * ROW], 9), 1]);
		const was = state.heightMap.height;
		expect([step(1.87), state.heightMap.height, state.renewed - renewed, heightsKept(view), (view as Any).docView.minWidth, again.mock.calls.length], "a large one").toEqual([true, was, 1, false, 700, 0]);
	});

	it("whether there is a loose picture is asked in the step itself: put on the page or taken off it after the zoom began, the step goes by what there is then", () => {
		for (const now of [true, false]) {
			const { state, view } = measured(LINES, 200);
			let loose = !now;
			heightsFollowScale(view, () => loose);
			loose = now;
			state.scaleY = 1.87;
			expect([state.heightOracle.refresh(true, px(ROW * 1.87)), heightsKept(view)]).toEqual([!now, now]);
			heightsFollowScale(view, LOOSE); state.scaleY = 1;
			expect(heightsKept(view), "a step begun, and not over").toBe(false);
		}
	});

	it("the last loose picture gone between two scales, before the editor asked for its row: it asks by its own way, and throws all away", () => {
		const { state, view, own } = measured(LINES, 200);
		heightsFollowScale(view, LOOSE); state.scaleY = 0.4;
		expect(state.heightOracle.refresh === own, "premise: a step waits").toBe(false);
		heightsFollowScale(view, () => false); state.scaleY = 1.87;
		expect([state.heightOracle.refresh === own, state.heightOracle.refresh(true, px(ROW * 1.87)), heightsKept(view)]).toEqual([true, true, false]);
	});

	it("letters made smaller far out in a note without a loose picture, thrown away at the next step: a picture put there then, its heights are kept from then on", () => {
		const { state, view, takes, asks } = measured(LINES, 200), hook = (heightsKnown as Any).create(view), row = 22.5, look = (): void => { hook.update({ docChanged: false }); };
		const plainStep = (to: number): boolean => { heightsFollowScale(view, () => false); state.scaleY = to; const anew = asks({ row }); look(); return anew; };
		look(); heightsFollowScale(view, () => false); state.scaleY = 0.1; asks(); look();
		expect(asks({ row }), "premise: it keeps its list").toBe(false); look();
		expect([plainStep(1), takes(1.87, { row })]).toEqual([true, false]);
	});

	it("letters made smaller far out, then a step after which the row is another whole px and the app's editor keeps its list all the same, for it is less than 0.3 px: a picture put on the page then, the next step throws the list away, and from then on it is kept", () => {
		const { state, view, takes, asks } = measured(LINES, 200, {}, (now, was) => Math.abs(now - was) > 0.3), hook = (heightsKnown as Any).create(view), row = 22.5, look = (): void => { hook.update({ docChanged: false }); };
		const plainStep = (to: number, high: number): boolean => { heightsFollowScale(view, () => false); state.scaleY = to; const anew = asks({ row: high }); look(); return anew; };
		look();
		expect(plainStep(0.1, ROW), "premise: far out all is thrown away").toBe(true);
		expect(asks({ row }), "premise: smaller letters, and it keeps its list").toBe(false); look();
		const was = Math.round(state.heightOracle.lineHeight);
		expect([plainStep(0.112, row), Math.round(state.heightOracle.lineHeight) - was], "premise: another whole px, and it keeps its list").toEqual([false, 1]);
		expect([takes(1, { row }), takes(1.87, { row })]).toEqual([true, false]);
	});

	const chooses = (view: EditorView, state: Any) => {
		const frames: (() => void)[] = [], getViewport = vi.fn((scrolled: number, target: unknown) => [scrolled, target]), viewportIsAppropriate = vi.fn((_: unknown, scrolled = 0) => scrolled !== -250);
		Object.setPrototypeOf(state, { getViewport, viewportIsAppropriate });
		Object.assign(view, { dom: { ownerDocument: { defaultView: { requestAnimationFrame: (f: () => void) => frames.push(f) } } } });
		return { getViewport, viewportIsAppropriate, frame: () => { for (const f of frames.splice(0)) f(); }, own: () => !Object.keys(state).some((k) => k === "getViewport" || k === "viewportIsAppropriate") };
	};

	it("a step whose heights it kept: for that frame and the next it chooses its lines as if nothing had scrolled, and again where one side has less than 250 px; then as ever, also after two such in one frame", () => {
		const { state, view, takes } = measured(LINES, 200), { getViewport, viewportIsAppropriate, frame, own } = chooses(view, state);
		expect(takes(1.87)).toBe(false);
		expect([state.getViewport(5000, "there"), getViewport.mock.contexts[0] === state], "asked as its own method").toEqual([[0, "there"], true]);
		expect([state.viewportIsAppropriate("lines", 5000), viewportIsAppropriate.mock.calls], "one side alone is not enough").toEqual([false, [["lines", 250], ["lines", -250]]]);
		frame(); drawBothSides(view); frame();
		expect(own(), "the second is not over").toBe(false);
		frame();
		expect([own(), state.getViewport(5000, null)]).toEqual([true, [5000, null]]);
	});

	it("thrown away, or built otherwise: it chooses its lines as ever, and the heights it kept it keeps", () => {
		const { state, view, takes } = measured(LINES, 200), { own } = chooses(view, state);
		expect([takes(1.87, { row: 30 }), own()]).toEqual([true, true]);
		for (const odd of [{ getViewport: undefined }, { viewportIsAppropriate: 7 }, { getViewport: () => "another's" }]) {
			const { state, view, takes } = measured(LINES, 200);
			chooses(view, state); Object.assign(state, odd);
			const { getViewport, viewportIsAppropriate } = state;
			expect([takes(1.87), heightsKept(view), state.getViewport === getViewport, state.viewportIsAppropriate === viewportIsAppropriate]).toEqual([false, true, true, true]);
		}
		expect(() => { drawBothSides({} as EditorView); }).not.toThrow();
	});

	it("letters of another size, or a text that wraps now and did not: thrown away, as ever", () => {
		for (const o of [{ row: 30 }, { row: 19 }, { wraps: false }]) {
			const { takes, own, state } = measured(LINES, 200);
			expect([takes(1.87, o), state.heightOracle.refresh === own], JSON.stringify(o)).toEqual([true, true]);
		}
	});

	it("two scales before the editor asks for its row of text, as while its pane is out of sight: by the first and the last", () => {
		const { state, view, takes, page } = measured(LINES, 200);
		heightsFollowScale(view, LOOSE); state.scaleY = 0.4;
		expect([takes(1.87), page()]).toEqual([false, near([...TRUE, 200 * ROW].map((h, i) => (i === 0 || i === 2 || i === 5 ? h / ROW * px(ROW * 1.87) / 1.87 : h)))]);
	});

	it("an editor that has its row of text by another name: multiplied, and thrown away by the editor right after, as before there was this", () => {
		for (const row of [undefined, {}, { lineHeight: ROW }, { lineHeight: NaN, refresh() { return true; } }, { lineHeight: "24", refresh() { return true; } }]) {
			const { state, view, page } = measured(LINES, 200, { heightOracle: row }), own = JSON.stringify(row), refresh = (row as Any)?.refresh;
			heightsFollowScale(view, LOOSE);
			expect(() => { state.scaleY = 1.87; }).not.toThrow();
			expect([page(), JSON.stringify(state.heightOracle), state.heightOracle?.refresh === refresh]).toEqual([near([...TRUE, 200 * ROW]), own, true]);
		}
	});

	it("a list that cannot be gone by once the editor asks: thrown away, and nothing thrown at the editor", () => {
		for (const spoil of [(s: Any) => { s.heightMap.height = NaN; }, (s: Any) => { s.updateScaler = () => { throw new Error("no"); }; }]) {
			const { state, view } = measured(LINES);
			heightsFollowScale(view, LOOSE); state.scaleY = 1.87; spoil(state);
			expect(state.heightOracle.refresh(true, px(ROW * 1.87))).toBe(true);
		}
	});
});
