import { afterEach, describe, expect, it, vi } from "vitest";
import { InkOverlayPlugin } from "./InkOverlay";
import { linesGrewLate } from "./InkOverlayPenSupport";
import { settleAnchorLines } from "./InkOverlayPinch";
import { canGrow } from "./PageUnderPen";

type Note = { line: number; at: { scrollLeft: number; scrollTop: number; clientHeight: number; addEventListener(type: string, on: () => void): void; removeEventListener(type: string): void }; overlay: any; doc: object };
const heard = new Map<string, () => void>();
async function ended(o: { outcome?: string; from?: number; zoom?: number; held?: boolean; drawn?: (n: Note) => void; later?: (n: Note) => void; measured?: (n: Note) => void; frame?: (n: Note, turn: number) => void; page?: string[]; after?: (n: Note) => Promise<unknown> } = {}) {
	const zoom = o.zoom ?? 1, hold = { outcome: o.outcome ?? "converged", request: {}, generation: 3, fromScale: o.from ?? 2, toScale: zoom }, frames: (() => void)[] = [], writes: number[] = [];
	const n: Note = { line: 1400 * zoom, at: { scrollLeft: 7, scrollTop: 1000, clientHeight: 800, addEventListener: (type, on) => { heard.set(type, on); }, removeEventListener: type => { heard.delete(type); } }, overlay: Object.create(InkOverlayPlugin.prototype), doc: { length: 5000 } };
	let measures = 0;
	Object.defineProperty(n.overlay, "winRef", { value: { requestAnimationFrame: (f: () => void) => frames.push(f) } });
	Object.assign(n.overlay, {
		retiring: false, panAnchorHold: hold, pinchPreview: false, frame: { locked: false }, viewportGeneration: 3, cssScale: zoom, scrollResidual: null,
		setViewportScroll(left: number, top: number) { expect(left, "across it stays").toBe(7); n.at.scrollTop = top; writes.push(top); },
		view: {
			viewState: { get scrollTop() { return n.at.scrollTop * zoom; } },
			contentDOM: { firstElementChild: null }, scrollDOM: n.at, scaleY: zoom, state: { get doc() { return n.doc; } }, lineBlockAt: () => ({ top: n.line }),
			requestMeasure: () => {}, elementAtHeight: () => { measures++; o.measured?.(n); },
		},
	});
	if (o.held !== false) settleAnchorLines.set(hold, { pos: 500, top: 1400, paintScale: zoom, dpr: 1 });
	const down = () => n.line / zoom - n.at.scrollTop;
	n.overlay.retirePanSettle("test");
	const inLoop = writes.length;
	if (o.page) Object.assign(n.overlay, { regularPage: {}, syncRegularPage: (held?: boolean) => { o.page!.push(`${held} at ${n.at.scrollTop}`); } });
	o.drawn?.(n);
	await Promise.resolve();
	const first = { down: down(), writes: writes.length };
	o.later?.(n);
	let turns = 0;
	while (frames.length > 0 && turns < 50) { turns++; o.frame?.(n, turns); frames.shift()!(); await Promise.resolve(); }
	await o.after?.(n);
	return { inLoop, first, down: down(), writes: writes.length, measures, turns };
}

describe("the line a zoom held is put back where the settle left it", () => {
	it("when the blocks above it got their real heights, before the next frame and in one move", async () => {
		expect(await ended({ drawn: n => { n.line += 300; } })).toEqual({ inLoop: 0, first: { down: 400, writes: 1 }, down: 400, writes: 1, measures: 1, turns: 1 });
	});
	it("when the editor moved the scroll itself", async () => {
		expect(await ended({ drawn: n => { n.line += 222; n.at.scrollTop += 3661; } })).toMatchObject({ first: { down: 400, writes: 1 }, down: 400, writes: 1 });
	});
	it("at the zoom the page is at: the editor counts painted px, the scroll its own", async () => {
		expect(await ended({ zoom: 1.5, drawn: n => { n.line += 300; } })).toMatchObject({ first: { down: 400, writes: 1 }, writes: 1 });
	});
	it("after a settle that used up its attempts too", async () => {
		expect((await ended({ outcome: "failed", drawn: n => { n.line -= 90; } })).down).toBe(400);
	});
	it("again when the place it went to brings new blocks in", async () => {
		let more = 2;
		expect(await ended({ drawn: n => { n.line += 300; }, measured: n => { if (more-- > 0) n.line += 50; } })).toMatchObject({ first: { down: 400, writes: 3 }, writes: 3 });
	});
	it("a frame later, when the heights changed only then", async () => {
		expect(await ended({ later: n => { n.line += 120; } })).toMatchObject({ first: { down: 400, writes: 0 }, down: 400, writes: 1 });
	});
	it("and the page takes the note's new height with the line at its place, before a repaint finds it and keeps the gap at its foot instead", async () => {
		const page: string[] = [];
		await ended({ page, drawn: n => { n.line += 300; } });
		expect(page, "once a look, after the move").toEqual(["true at 1300", "true at 1300"]);
		await ended({ page, outcome: "pending", drawn: n => { n.line += 300; } });
		expect(page.length, "not after a settle that somebody ended").toBe(2);
	});
	it("in as many frames as it takes, where the editor gives its loop up again and again, and not in one more", async () => {
		let more = 30;
		expect(await ended({ drawn: n => { n.line += 300; }, measured: n => { if (more-- > 0) n.line += 50; } })).toMatchObject({ first: { writes: 4 }, down: 400, writes: 31, turns: 7 });
	});
	it("four times a look at most, a look a frame and twelve in all, where every measure moves it on", async () => {
		expect(await ended({ drawn: n => { n.line += 300; }, measured: n => { n.line += 50; } })).toMatchObject({ first: { writes: 4 }, writes: 48, turns: 11 });
	});
	it.each<[string, (n: Note) => void]>([
		["a pen is down", n => { n.overlay.frame.locked = true; }],
		["another zoom was made", n => { n.overlay.viewportGeneration++; }],
		["the text was changed", n => { n.doc = { length: 5001 }; }],
	])("no further once %s between two of those looks", async (_, then) => {
		expect(await ended({ drawn: n => { n.line += 300; }, measured: n => { n.line += 50; }, frame: (n, turn) => { if (turn === 3) then(n); } })).toMatchObject({ writes: 12, turns: 3 });
	});
	it("no further once somebody else scrolled between two of those looks", async () => {
		expect(await ended({ drawn: n => { n.line += 300; }, measured: n => { n.line += 50; }, frame: (n, turn) => { if (turn === 3) n.at.scrollTop += 60; } })).toMatchObject({ writes: 12, turns: 3 });
	});
});

async function painted(moves: number[], with_: object = {}): Promise<number[]> {
	const made: number[] = [];
	let look = 1;
	const { turns } = await ended({
		drawn: n => { n.line += 300; Object.assign(n.overlay, { shownMoves: 0, container: {}, builder: null, mode: "ink", inkPaintAwaitsMeasure: false, repaintQueued: true, inQueuedFrame: false, repaint() { made.push(look); }, ...with_ }); },
		measured: n => { n.line += 50; if (moves.includes(look)) n.overlay.shownMoves++; }, frame: (_, turn) => { look = turn + 1; },
	});
	expect(turns, "premise: twelve looks").toBe(11);
	return made;
}
describe("ink that a look's measures moved is drawn in that look, before its frame shows", () => {
	it("once, however many of its measures moved it", async () => { expect(await painted([1])).toEqual([1]); });
	it("in the looks that moved it alone, not in each", async () => { expect(await painted([1, 5])).toEqual([1, 5]); });
	it("in none where none moved it", async () => { expect(await painted([])).toEqual([]); });
	it.each<[string, object]>([["a stroke is being built", { builder: {} }], ["another tool is in use", { mode: "lasso" }], ["no repaint waits", { repaintQueued: false }]])("not where %s", async (_, with_) => { expect(await painted([1, 5], with_)).toEqual([]); });
});

describe("nothing is written and nothing is measured", () => {
	const none = { writes: 0, measures: 0, turns: 1 };
	it("where the line stands as the settle left it", async () => { expect(await ended()).toMatchObject(none); });
	it("for less than a px on the screen", async () => { expect(await ended({ drawn: n => { n.line += 0.9; } })).toMatchObject(none); });
	it.each<[string, Parameters<typeof ended>[0]]>([
		["after a settle that somebody ended", { outcome: "pending" }],
		["after a zoom that held no line", { held: false }],
		["after a drag that changed no zoom", { from: 1 }],
	])("%s", async (_, o) => { expect(await ended({ ...o, drawn: n => { n.line += 300; } })).toMatchObject(none); });
	it.each<[string, (n: Note) => void]>([
		["while a pen is down", n => { n.overlay.frame.locked = true; }],
		["while the router holds a contact that froze nothing", n => { n.overlay.router = { isStroking: true }; }],
		["in a new pinch", n => { n.overlay.pinchPreview = true; }],
		["while the next settle runs", n => { n.overlay.panAnchorHold = {}; }],
		["after another zoom", n => { n.overlay.viewportGeneration++; }],
		["when the text was changed", n => { n.doc = { length: 5001 }; }],
		["once the overlay is gone", n => { n.overlay.retiring = true; }],
	])("%s", async (_, then) => { expect(await ended({ drawn: n => { n.line += 300; then(n); } })).toMatchObject(none); });
	it("a frame later, when the page was scrolled since", async () => { expect(await ended({ later: n => { n.line += 120; n.at.scrollTop += 60; } })).toMatchObject(none); });
	it("once the pen that held it back is up: the lines may be drawn then, the scroll stays as the stroke left it", async () => {
		expect(await ended({ drawn: n => { n.line += 300; n.overlay.frame.locked = true; }, later: n => { n.overlay.frame.locked = false; n.overlay.viewportGeneration++; n.overlay.drawOwedLines(); } })).toMatchObject(none);
	});
});

describe("for three seconds after the landing the line is put back whenever the editor says that something changed", () => {
	afterEach(() => vi.restoreAllMocks());
	const says = (kind: "transaction" | "measure", by: number, task?: (n: Note) => void) => async (n: Note) => {
		n.overlay.container ??= {};
		n.line += by;
		linesGrewLate(n.overlay, { transactions: kind === "transaction" ? [{}] : [] } as any);
		task?.(n);
		await Promise.resolve();
	};
	it.each(["transaction", "measure"] as const)("in the task of the %s, in one move", async kind => { expect(await ended({ after: says(kind, 300) })).toMatchObject({ down: 400, writes: 1 }); });
	it("once for all it says in one task", async () => {
		expect(await ended({ after: says("transaction", 300, n => { linesGrewLate(n.overlay, { transactions: [] } as any); linesGrewLate(n.overlay, { transactions: [] } as any); }) })).toMatchObject({ down: 400, writes: 1, measures: 2 });
	});
	it("each time, from where the zoom put it and not from the time before", async () => {
		const r = await ended({ after: async n => { for (let i = 0; i < 20; i++) await says("transaction", 0.9)(n); } });
		expect(r.writes).toBe(10);
		expect(r.down).toBeCloseTo(400, 6);
	});
	it("also where the editor moved the scroll by its own count in that measure", async () => { expect(await ended({ after: says("measure", 300, n => { n.at.scrollTop += 270; }) })).toMatchObject({ down: 400, writes: 1 }); });
	it("still 2.9 s later", async () => { expect(await ended({ after: async n => { const now = performance.now(); vi.spyOn(performance, "now").mockImplementation(() => now + 2900); await says("transaction", 300)(n); } })).toMatchObject({ down: 400, writes: 1 }); });
	it("not by a px where nothing grew above it", async () => { expect(await ended({ after: says("transaction", 0) })).toMatchObject({ down: 400, writes: 0 }); });
	it.each<[string, (n: Note) => void]>([
		["the wheel was turned, before its first px", () => { heard.get("wheel")!(); }],
		["the editor was asked to go somewhere", n => { n.overlay.retirePanSettle("a scroll request the overlay did not issue"); }],
		["the page was scrolled", n => { n.at.scrollTop += 60; }],
		["the text was changed", n => { n.doc = { length: 5001 }; }],
		["another zoom was made", n => { n.overlay.viewportGeneration++; }],
		["another zoom is being made", n => { n.overlay.pinchPreview = true; }],
		["Infinite canvas was switched on", n => { n.overlay.canvasMode = true; }],
		["a pen is down", n => { n.overlay.frame.locked = true; }],
		["the pane was hidden", n => { n.at.clientHeight = 0; }],
		["the overlay was taken down", n => { n.overlay.container = null; n.overlay.retiring = true; }],
		["three seconds have gone by", () => { const now = performance.now(); vi.spyOn(performance, "now").mockImplementation(() => now + 3001); }],
	])("no more once %s, and nobody listens then", async (_, then) => {
		expect(await ended({ after: async n => { n.overlay.container = {}; then(n); await says("transaction", 300)(n); } })).toMatchObject({ writes: 0 });
		expect(heard.has("wheel")).toBe(false);
	});
	it.each<[string, number, number, boolean]>([
		["2.9 s after the landing", 2, 2900, true], ["3.1 s after it", 2, 3100, false], ["right after a drag that changed no zoom", 1, 0, false],
	])("a pen or a finger that comes down %s has its row kept: from %d to 1, %d ms on, %s", async (_, from, ms, kept) => {
		let can: boolean | undefined;
		await ended({ from, after: async n => { const now = performance.now(); vi.spyOn(performance, "now").mockImplementation(() => now + ms); can = canGrow(n.overlay); } });
		expect(can).toBe(kept);
	});
	it("nor in the second look, where the editor had measured and was asked to go somewhere between the two", async () => {
		expect(await ended({ later: n => { n.overlay.container = {}; void says("measure", 300, () => { n.overlay.retirePanSettle("a scroll request the overlay did not issue"); n.at.scrollTop += 900; })(n); } })).toMatchObject({ writes: 0 });
	});
	it("nor where somebody writes the scroll himself in the task of a change", async () => { expect(await ended({ after: says("transaction", 300, n => { n.at.scrollTop += 900; }) })).toMatchObject({ writes: 0 }); });
});
