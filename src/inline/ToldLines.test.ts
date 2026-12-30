import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InkOverlayPlugin } from "./InkOverlay";
import { settleAnchorLines } from "./InkOverlayPinch";
import { linesTold, linesUntold, tellLines } from "./ToldLines";

type Range = { from: number; to: number };
const OLD: Range[] = [{ from: 100, to: 299 }], CHOSEN: Range[] = [{ from: 400, to: 599 }];
const piece = (cls: string, pos: number) => ({ pos, classList: { contains: (c: string) => c === cls }, nextElementSibling: null as unknown });
const row = (...all: ReturnType<typeof piece>[]) => { all.forEach((p, i) => { p.nextElementSibling = all[i + 1] ?? null; }); return all[0]!; };
const BEHIND = () => row(piece("cm-gap", 0), piece("cm-line", 100), piece("cm-gap", 300)), DRAWN = () => row(piece("cm-gap", 0), piece("cm-line", 400), piece("cm-gap", 600));
async function ended(o: { by?: "claims" | "writes" | "finger"; used?: boolean; told?: boolean; broken?: boolean; drawn?: boolean; block?: boolean; held?: boolean; outcome?: string; from?: number; field?: boolean; with?: object; later?: (at: { scrollTop: number }, again: () => void) => void } = {}) {
	const hold = { outcome: o.outcome ?? "failed", request: {}, generation: 3, fromScale: o.from ?? 1, toScale: 0.25 }, frames: (() => void)[] = [], at = { scrollTop: 50, scrollLeft: 0, addEventListener: () => {}, removeEventListener: () => {} }, asked: boolean[] = [];
	let list = OLD, shown = o.drawn ? DRAWN() : BEHIND();
	const viewState = o.field === false ? {} : { get visibleRanges() { return list; }, set visibleRanges(to) { list = to; } };
	const view: any = {
		viewState, get visibleRanges() { return list; }, scrollDOM: at, viewport: CHOSEN[0], scaleY: 0.25, state: { doc: { length: 1000 } },
		contentDOM: { get firstElementChild() { return shown; } }, posAtDOM: (e: { pos: number }) => e.pos, lineBlockAt: () => ({ top: 0, bottom: 0 }), requestMeasure: () => {}, elementAtHeight: () => {},
		dispatch: () => {
			if (o.broken) throw new Error("no");
			const told = list.length === 0 && !o.block;
			asked.push(told); shown = DRAWN(); if (!o.block) list = CHOSEN;
			linesTold(view, { viewportChanged: told } as any);
		},
	};
	if (o.held) settleAnchorLines.set(hold as any, { pos: 500, top: 0, paintScale: 0.25, dpr: 1 });
	linesTold(view, { viewportChanged: true } as any);
	list = o.block ? [] : CHOSEN;
	if (o.told) linesTold(view, { viewportChanged: true } as any);
	const overlay = Object.create(InkOverlayPlugin.prototype) as any;
	Object.defineProperty(overlay, "winRef", { value: { requestAnimationFrame: (f: () => void) => frames.push(f) } });
	Object.assign(overlay, { retiring: false, panAnchorHold: hold, pinchPreview: false, frame: { locked: false }, router: { isStroking: o.by === "claims" || o.by === "writes", claimY: o.by === "claims" ? 300 : null }, viewportGeneration: 3, cssScale: 0.25, view });
	if (!o.by || o.used) overlay.retirePanSettle("test");
	if (o.by) overlay.retirePanSettle("viewport input");
	const atOnce = asked.slice();
	Object.assign(overlay, o.with);
	await Promise.resolve();
	const first = asked.slice();
	o.later?.(at, () => { shown = BEHIND(); list = OLD; });
	while (frames.length) { frames.shift()!(); await Promise.resolve(); }
	return { atOnce, first, asked, overlay };
}

describe("lines a zoom left chosen and told to nobody", () => {
	it.each(["failed", "converged"])("are told of as they are drawn, once, after a settle that %s", async outcome => expect((await ended({ outcome })).asked).toEqual([true]));
	it("are told of where somebody else had drawn them, once", async () => expect((await ended({ drawn: true })).asked).toEqual([true]));
	it("not where one block fills the pane, with no line of text: nothing is asked, or it would be again and again", async () => expect((await ended({ drawn: true, block: true })).asked).toEqual([]));
	it("in the next frame, where the first look came under a pen that is gone by then", async () => {
		const pen = { locked: true }, r = await ended({ drawn: true, with: { frame: pen }, later: () => { pen.locked = false; } });
		expect([r.first, r.asked]).toEqual([[], [true]]);
	});
	it("not in the next frame, where the page was scrolled since the first look", async () => {
		const r = await ended({ held: true, later: (at, again) => { at.scrollTop += 300; again(); } });
		expect([r.first, r.asked]).toEqual([[true], [true, false]]);
	});
});

describe("where the look does not go on they are drawn as before, with no word", () => {
	it.each<[string, Parameters<typeof ended>[0]]>([
		["a settle somebody ended", { outcome: "pending" }],
		["a drag that changed no zoom", { from: 0.25 }],
		["another settle open by then", { with: { panAnchorHold: { outcome: "pending" } } }],
		["a new zoom under the fingers", { with: { pinchPreview: {} } }],
		["the viewport another one by then", { with: { viewportGeneration: 4 } }],
	])("%s", async (_, o) => {
		const r = await ended(o);
		expect(r.asked).toEqual([false]);
		expect((await ended({ ...o, drawn: true })).asked, "and nothing where they are drawn").toEqual([]);
	});
	it("under a pen nothing, and after it no word: nothing holds the page there", async () => {
		const r = await ended({ with: { frame: { locked: true } } });
		expect(r.asked).toEqual([]);
		r.overlay.frame.locked = false;
		r.overlay.drawOwedLines();
		await Promise.resolve();
		expect(r.asked).toEqual([false]);
	});
});

describe("a pen that comes down as the zoom ends", () => {
	const writes = { frame: { locked: true }, router: { isStroking: true, claimY: null } };
	it.each<[string, Parameters<typeof ended>[0]]>([
		["it ends the settle", { outcome: "pending" }],
		["it ends the settle, and somebody else has drawn the lines", { outcome: "pending", drawn: true }],
		["the settle has ended by itself just before", { outcome: "converged", used: true }],
		["the settle has given up just before", { outcome: "failed", used: true, held: true }],
	])("has the lines told of before its first point, once, and nothing is asked under it: %s", async (_, o) => {
		const r = await ended({ by: "claims", with: writes, ...o });
		expect([r.atOnce, r.asked]).toEqual([[true], [true]]);
	});
	it.each<[string, Parameters<typeof ended>[0]]>([
		["the editor had told of its lines", { told: true }],
		["no zoom changed", { from: 0.25 }],
		["it writes already", { by: "writes" }],
	])("has nothing asked before its first point nor under it: %s", async (_, o) => {
		const r = await ended({ by: "claims", outcome: "pending", with: writes, ...o });
		expect([r.atOnce, r.asked]).toEqual([[], []]);
	});
	it("a finger has the lines drawn as before, with no word and not in its own call", async () => {
		const r = await ended({ by: "finger", outcome: "pending" });
		expect([r.atOnce, r.asked]).toEqual([[], [false]]);
	});
	it("keeps its stroke where the editor takes no transaction", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		expect((await ended({ by: "claims", outcome: "pending", broken: true, with: writes })).asked).toEqual([]);
		expect(error).toHaveBeenCalledTimes(1);
		error.mockRestore();
	});
});

describe("old ink with no line of its own", () => {
	it("takes none from lines that were told to nobody, and waits for the next that are drawn", () => {
		const timers: (() => void)[] = [], took = vi.fn(() => 0), view = { visibleRanges: OLD } as any, overlay = Object.create(InkOverlayPlugin.prototype) as any;
		Object.defineProperty(overlay, "winRef", { value: { setTimeout: (f: () => void) => timers.push(f) } });
		Object.assign(overlay, { container: {}, filePath: () => "told.md", lineDrawnAt: -1e6, frame: { locked: false }, builder: null, router: null, pinchRefScale: null, pinchScaleNow: 1, lineOnScreen: () => true,
			lineAnchorState: { follow: { any: false }, generation: 0, anchorMeasured: took }, requestLineBoxes: () => {}, view });
		const pass = () => { overlay.armLineAnchorPass("told.md", 300); timers.shift()!(); return [took.mock.calls.length, overlay.lineAnchorPassWaits]; };
		linesTold(view, { viewportChanged: true } as any);
		view.visibleRanges = CHOSEN;
		expect(pass()).toEqual([0, true]);
		linesTold(view, { viewportChanged: true } as any);
		expect(pass()).toEqual([1, false]);
	});
});

describe("the editor's own list of lines", () => {
	afterEach(() => vi.restoreAllMocks());
	it("is in the npm build of @codemirror/view: compared with the lines it draws in each transaction, and written there", () => {
		const dist = readFileSync("node_modules/@codemirror/view/dist/index.js", "utf8").replace(/\r\n/g, "\n");
		expect(dist.match(/^ {8}this\.visibleRanges = \[\];$/gm)?.length ?? 0, "declared in ViewState").toBe(1);
		expect(dist.match(/update\.flags \|= this\.computeVisibleRanges\(update\.changes\);/g)?.length ?? 0, "asked in each transaction").toBe(1);
		expect(dist.match(/if \(ranges\.length != this\.visibleRanges\.length\) \{\n {12}changed = 8 .*\| 4 /g)?.length ?? 0, "another length is a change").toBe(1);
		expect(dist.match(/^ {8}this\.visibleRanges = ranges;$/gm)?.length ?? 0, "written in the same step").toBe(1);
	});
	it("where it is missing or takes no writing the lines are drawn all the same, and the console is told once", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const plain = { viewState: { visibleRanges: CHOSEN } } as any;
		expect([tellLines(plain), plain.viewState.visibleRanges, warn.mock.calls.length]).toEqual([true, [], 0]);
		expect((await ended({ field: false })).asked, "drawn with no word, and asked once").toEqual([false]);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0]![0])).toContain("viewState.visibleRanges");
		const locked = { viewState: Object.defineProperty({}, "visibleRanges", { get: () => CHOSEN }) } as any, thrown = { get viewState() { throw new Error("gone"); } } as any;
		expect([tellLines(locked), tellLines(thrown), tellLines({} as any)]).toEqual([false, false, false]);
		expect(warn).toHaveBeenCalledTimes(1);
	});
	it("an editor that told of its lines last, or was never heard, has nothing to be told of", () => {
		const view = { visibleRanges: CHOSEN } as any;
		expect(linesUntold(view), "never heard").toBe(false);
		linesTold(view, { viewportChanged: true } as any);
		expect(linesUntold(view)).toBe(false);
		view.visibleRanges = [{ from: 400, to: 600 }];
		linesTold(view, { viewportChanged: false } as any);
		expect(linesUntold(view), "an update that says nothing of the lines").toBe(true);
		linesTold(view);
		expect(linesUntold(view), "an overlay made on the editor, with another note open in it before").toBe(false);
		view.visibleRanges = [];
		expect(linesUntold(view), "no line of text").toBe(false);
	});
});
