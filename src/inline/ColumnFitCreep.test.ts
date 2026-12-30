import { afterEach, describe, expect, it, vi } from "vitest";

import { InkOverlayPlugin, inlineInk } from "./InkOverlay";

const HELD = 700;
const GUTTER = 30;
const FILE_LINE_WIDTH = 760;
const ROOM = 1200;
const CAP_SIZER_VAR = "--handwriting-note-column-cap-sizer";

type Entry = { target: unknown; contentRect: { width: number }; borderBoxSize?: Array<{ inlineSize: number }> };

class FakeElement {}

function lay(sizerW: number, gutter: number, d: number): number {
	return Math.min(sizerW - gutter, HELD) - d;
}

function rig(seed: { room: number; sizer: number; content: number } = { room: ROOM, sizer: FILE_LINE_WIDTH, content: FILE_LINE_WIDTH - GUTTER }) {
	(globalThis as unknown as { HTMLElement: unknown }).HTMLElement ??= FakeElement;
	const El = (globalThis as unknown as { HTMLElement: new () => object }).HTMLElement;
	const vars = new Map<string, string>();
	const classes = new Set<string>();
	let capWrites = 0;
	const pane = {
		classList: {
			remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
			toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)),
			contains: (c: string) => classes.has(c),
		},
		style: {
			setProperty: (k: string, v: string) => {
				if (k === CAP_SIZER_VAR) capWrites++;
				vars.set(k, v);
			},
			removeProperty: (k: string) => {
				if (k === CAP_SIZER_VAR && vars.has(k)) capWrites++;
				vars.delete(k);
			},
		},
	};
	const sizer = Object.assign(new El(), { offsetWidth: seed.sizer });
	const content = { offsetWidth: seed.content, closest: (sel: string) => (sel === ".cm-sizer" ? sizer : null) };
	const scroller = { clientWidth: seed.room };
	let observer: { cb: (e: Entry[]) => void } | null = null;
	class RO {
		cb: (e: Entry[]) => void;
		constructor(cb: (e: Entry[]) => void) { this.cb = cb; observer = this; }
		observe(): void {}
		unobserve(): void {}
		disconnect(): void {}
	}
	let frames: Array<() => void> = [];
	const tick = (): void => {
		const due = frames;
		frames = [];
		for (const f of due) f();
	};
	const win = {
		ResizeObserver: RO,
		getComputedStyle: () => ({ paddingLeft: "0", paddingRight: "0" }),
		requestAnimationFrame: (f: () => void): number => frames.push(f),
		cancelAnimationFrame: (): void => {},
	};
	const ov = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	Object.assign(ov as object, {
		view: {
			dom: { parentElement: pane, ownerDocument: { defaultView: win } },
			scrollDOM: scroller,
			contentDOM: content,
			viewState: { mustMeasureContent: false },
			requestMeasure: () => {},
		},
		filePath: () => "creep.md",
		canvasMode: false,
		requestLineSignature: () => {},
		viewportLayout: null,
	});
	const cap = (): number | null => ov.columnCapSizer ?? null;
	const report = (sizerW: number, contentW: number, room?: number): void => {
		const entries: Entry[] = [];
		if (room !== undefined) entries.push({ target: scroller, contentRect: { width: room } });
		entries.push(
			{ target: sizer, contentRect: { width: sizerW }, borderBoxSize: [{ inlineSize: sizerW }] },
			{ target: content, contentRect: { width: contentW }, borderBoxSize: [{ inlineSize: contentW }] },
		);
		observer!.cb(entries);
	};
	const r = {
		start: () => { ov.applyColumnHold(); },
		cap,
		capped: () => ov.columnCapped === true,
		capVar: () => vars.get(CAP_SIZER_VAR) ?? null,
		writes: () => capWrites,
		frame: tick,
		pending: () => frames.length,
		round: (sizerW: number, contentW: number, room?: number) => {
			tick();
			report(sizerW, contentW, room);
		},
		settle: (n: number, gutter: number, d: number, room?: number) => {
			let widest = cap() ?? 0;
			let text = 0;
			for (let i = 0; i < n; i++) {
				tick();
				widest = Math.max(widest, cap() ?? 0);
				const s = cap() ?? FILE_LINE_WIDTH;
				text = lay(s, gutter, d);
				report(s, text, i === 0 ? room : undefined);
				widest = Math.max(widest, cap() ?? 0);
			}
			return { widest, text };
		},
	};
	return r;
}

describe("a capped column whose content comes out a little short of its width", () => {
	afterEach(() => vi.restoreAllMocks());

	for (const d of [0.3, 5]) {
		it(`the content ${d} px short of the held width, the sizer reported at the cap it was given: 60 rounds end at the starting cap, never above it plus ${d}, in at most two cap writes`, () => {
			vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(HELD);
			const r = rig();
			r.start();
			expect(r.capped(), "capped at the start").toBe(true);
			const start = r.cap()!;
			expect(start, "the cap at the start is the width plus the gutter").toBe(HELD + GUTTER);
			const writesAtStart = r.writes();
			const seen: Record<number, number | null> = {};
			let widest = start;
			for (let n = 1; n <= 60; n++) {
				r.round(r.cap() ?? FILE_LINE_WIDTH, HELD - d);
				widest = Math.max(widest, r.cap() ?? 0);
				if (n === 2 || n === 5 || n === 60) seen[n] = r.cap();
			}
			expect.soft(seen[2], `cap after 2 rounds (start ${start}, capped ${r.capped()})`).toBe(start);
			expect.soft(seen[5], `cap after 5 rounds (start ${start})`).toBe(start);
			expect.soft(seen[60], `cap after 60 rounds (start ${start}); still capped: ${r.capped()}`).toBe(start);
			expect.soft(widest, `the widest cap over the rounds (start ${start}, d ${d})`).toBeLessThanOrEqual(start + d + 1e-9);
			expect.soft(r.writes() - writesAtStart, "cap writes over the 60 rounds").toBeLessThanOrEqual(2);
			expect.soft(r.capped(), "still capped").toBe(true);
		});
	}

	it("a gutter that really widens by 20 while capped: one round takes it, and the cap holds there over the next 10 rounds", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(HELD);
		const r = rig();
		r.start();
		expect(r.capped(), "capped at the start").toBe(true);
		const start = r.cap()!;
		r.round(start, HELD - 20);
		expect(r.cap(), "one round takes the wider gutter").toBe(HELD + GUTTER + 20);
		expect(r.capVar(), "the cap is written to the pane").toBe(`${HELD + GUTTER + 20}px`);
		for (let n = 1; n <= 10; n++) r.round(r.cap()!, HELD);
		expect(r.cap(), "the cap holds after 10 more rounds").toBe(HELD + GUTTER + 20);
		expect(r.capped(), "still capped").toBe(true);
	});

	for (const more of [5, 10, 20]) {
		it(`a gutter that widens by 10, then by ${more} more while that widening is tried: the cap ends at the width plus the whole gutter, the text at the held width`, () => {
			vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(HELD);
			const r = rig();
			r.start();
			const start = r.cap()!;
			r.round(start, HELD - 10);
			expect(r.cap(), "the first round takes the 10").toBe(start + 10);
			const after = r.settle(60, GUTTER + 10 + more, 0);
			expect.soft(r.cap(), `the cap after 60 rounds (start ${start})`).toBe(start + 10 + more);
			expect.soft(after.text, "the text at the held width").toBe(HELD);
			expect.soft(r.capped(), "still capped").toBe(true);
		});
	}

	it("a gutter that widens by 10, then by 10 more on the next report: never above the width plus the gutter at any report; by the third report after the last widening the text is at the held width and the cap the width plus the gutter; then nothing is written", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(HELD);
		const r = rig();
		r.start();
		const start = r.cap()!;
		expect(start, "the cap at the start is the width plus the gutter").toBe(HELD + GUTTER);
		const rows: Array<{ gutter: number; widest: number; text: number; cap: number | null; writes: number }> = [];
		const report = (gutter: number): void => {
			const w = r.writes();
			const { widest, text } = r.settle(1, gutter, 0);
			rows.push({ gutter, widest, text, cap: r.cap(), writes: r.writes() - w });
		};
		report(GUTTER + 10);
		report(GUTTER + 20);
		for (let n = 1; n <= 3; n++) report(GUTTER + 20);
		const seen = JSON.stringify(rows);
		rows.forEach((row, i) =>
			expect.soft(row.widest, `report ${i + 1}: the cap never above the width plus the gutter ${row.gutter}; ${seen}`).toBeLessThanOrEqual(HELD + row.gutter),
		);
		const third = rows[4]!;
		expect.soft(third.text, `the third report after the last widening: the text at the held width; ${seen}`).toBe(HELD);
		expect.soft(third.cap, `the third report after the last widening: the cap the width plus the gutter; ${seen}`).toBe(HELD + GUTTER + 20);
		const writes = r.writes();
		for (let n = 1; n <= 20; n++) report(GUTTER + 20);
		const rest = rows.slice(5);
		expect.soft(r.writes() - writes, `cap writes over the 20 reports after the third; ${JSON.stringify(rest)}`).toBe(0);
		expect.soft(rest.every((row) => row.text === HELD && row.cap === HELD + GUTTER + 20), `the 20 reports after the third; ${JSON.stringify(rest)}`).toBe(true);
		expect.soft(r.capped(), "still capped").toBe(true);
	});

	it("a 5 px shortfall learned first, then a gutter that widens by 20: the cap ends at the start plus 20, the text as wide as it can be", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(HELD);
		const r = rig();
		r.start();
		const start = r.cap()!;
		const learned = r.settle(10, GUTTER, 5);
		expect.soft(r.cap(), "the shortfall alone leaves the cap at the start").toBe(start);
		expect.soft(learned.text, "the text 5 short").toBe(HELD - 5);
		const after = r.settle(20, GUTTER + 20, 5);
		expect.soft(r.cap(), `the cap after the gutter (start ${start})`).toBe(start + 20);
		expect.soft(after.text, "the text as wide as it can be, its own 5 short").toBe(HELD - 5);
		expect.soft(r.capped(), "still capped").toBe(true);
	});

	it("a 5 px shortfall and a gutter that widens by 20 in the same round: the cap ends at the start plus 20, the text as wide as it can be", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(HELD);
		const r = rig();
		r.start();
		const start = r.cap()!;
		const after = r.settle(20, GUTTER + 20, 5);
		expect.soft(r.cap(), `the cap after the gutter (start ${start})`).toBe(start + 20);
		expect.soft(after.text, "the text as wide as it can be, its own 5 short").toBe(HELD - 5);
		expect.soft(r.capped(), "still capped").toBe(true);
	});

	it("a 5 px shortfall learned, then at a room change those 5 px become room the text can take: the text is back at the held width", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(HELD);
		const r = rig();
		r.start();
		const start = r.cap()!;
		r.settle(10, GUTTER, 5);
		expect.soft(r.cap(), "the shortfall learned, the cap at the start").toBe(start);
		const after = r.settle(20, GUTTER + 5, 0, ROOM - 100);
		expect.soft(after.text, "the text back at the held width").toBe(HELD);
		expect.soft(r.cap(), `the cap takes the 5 px (start ${start})`).toBe(start + 5);
		expect.soft(r.capped(), "still capped").toBe(true);
	});

	it("a 5 px shortfall learned, then a room change with the shortfall still there: asked again in at most two cap writes, the cap back at the start", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(HELD);
		const r = rig();
		r.start();
		const start = r.cap()!;
		r.settle(10, GUTTER, 5);
		const writes = r.writes();
		const after = r.settle(20, GUTTER, 5, ROOM - 100);
		expect.soft(r.cap(), `the cap after the room change (start ${start})`).toBe(start);
		expect.soft(after.widest, "never above the start plus the shortfall").toBeLessThanOrEqual(start + 5 + 1e-9);
		expect.soft(r.writes() - writes, "cap writes after the room change").toBeLessThanOrEqual(2);
		expect.soft(after.text, "the text 5 short").toBe(HELD - 5);
	});

	it("a pane with room for the cap but not for a widening, the text 5 px short under the cap: the widening takes the cap off once, the pane's own layout answers it, and the cap comes back to stay", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(HELD);
		const room = HELD + GUTTER + 2;
		const r = rig({ room, sizer: room, content: room - GUTTER });
		r.start();
		expect(r.capped(), "capped at the start").toBe(true);
		const start = r.cap()!;
		const writes = r.writes();
		let flips = 0, was = true, text = 0;
		for (let n = 0; n < 60; n++) {
			const s = r.capped() ? r.cap()! : room;
			text = r.capped() ? lay(s, GUTTER, 5) : room - GUTTER;
			r.round(s, text);
			if (r.capped() !== was) { flips++; was = r.capped(); }
		}
		expect.soft(r.capped(), "capped after 60 rounds").toBe(true);
		expect.soft(r.cap(), `the cap where it started (${start})`).toBe(start);
		expect.soft(text, "the text 5 short under the cap").toBe(HELD - 5);
		expect.soft(flips, "times the cap came off or came back").toBeLessThanOrEqual(2);
		expect.soft(r.writes() - writes, "cap writes over the 60 rounds, set or removed").toBeLessThanOrEqual(2);
	});

	for (const c of [
		{ what: "a real shortfall of 5", gutter: GUTTER, d: 5, more: 0, text: HELD - 5 },
		{ what: "a gutter 5 wider", gutter: GUTTER + 5, d: 0, more: 5, text: HELD },
	])
		it(`30 rounds, each with a new room, and ${c.what}: the cap is not widened while the room moves, and once it holds still at most two cap writes put the text where it can be`, () => {
			vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(HELD);
			const r = rig();
			r.start();
			const start = r.cap()!;
			const writes = r.writes();
			let widest = start, text = 0;
			for (let n = 1; n <= 30; n++) {
				const s = r.cap()!;
				text = lay(s, c.gutter, c.d);
				r.round(s, text, ROOM - n);
				widest = Math.max(widest, r.cap() ?? 0);
			}
			expect.soft(widest, `the widest cap while the room moved (start ${start})`).toBe(start);
			expect.soft(r.writes() - writes, "cap writes while the room moved").toBe(0);
			const still = r.writes();
			let s = r.cap()!;
			for (let f = 0; f < 20; f++) {
				if (r.cap() !== s) {
					s = r.cap()!;
					text = lay(s, c.gutter, c.d);
					r.round(s, text);
				} else r.frame();
			}
			expect.soft(r.writes() - still, "cap writes once the room held still").toBeLessThanOrEqual(2);
			expect.soft(r.cap(), `the cap once the room held still (start ${start})`).toBe(start + c.more);
			expect.soft(text, "the text as wide as it can be").toBe(c.text);
			expect.soft(r.capped(), "still capped").toBe(true);
		});

	for (const between of [1, 7])
		it(`30 moves of the room with ${between} still frame${between === 1 ? "" : "s"} between them, and a real shortfall of 5: the cap is never widened while the room has not held still`, () => {
			vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(HELD);
			const r = rig();
			r.start();
			const start = r.cap()!;
			let widest = start;
			for (let n = 1; n <= 30; n++) {
				widest = Math.max(widest, r.settle(1, GUTTER, 5, ROOM - n).widest);
				for (let f = 0; f < between; f++) {
					r.frame();
					widest = Math.max(widest, r.cap() ?? 0);
				}
			}
			expect.soft(widest, `the widest cap over the moves (start ${start})`).toBe(start);
		});

	for (const c of [
		{ what: "a real shortfall of 5", gutter: GUTTER, d: 5, more: 0, text: HELD - 5 },
		{ what: "a gutter 5 wider", gutter: GUTTER + 5, d: 0, more: 5, text: HELD },
	])
		it(`after the last of 30 moves, with ${c.what}: the one trial comes once eight whole frames have held still, not before, in at most two cap writes`, () => {
			vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(HELD);
			const r = rig();
			r.start();
			const start = r.cap()!;
			for (let n = 1; n <= 30; n++) r.settle(1, c.gutter, c.d, ROOM - n);
			const writes = r.writes();
			const caps: Array<number | null> = [];
			for (let f = 1; f <= 9; f++) {
				r.frame();
				caps.push(r.cap());
			}
			expect.soft(caps.slice(0, 8), `the cap over the eight still frames (start ${start})`).toEqual(Array(8).fill(start));
			expect.soft(caps[8], "the trial once they have passed").toBe(start + 5);
			let s = r.cap()!, text = 0;
			for (let f = 0; f < 10; f++) {
				if (f === 0 || r.cap() !== s) {
					s = r.cap()!;
					text = lay(s, c.gutter, c.d);
					r.round(s, text);
				} else r.frame();
			}
			expect.soft(r.writes() - writes, "cap writes after the last move").toBeLessThanOrEqual(2);
			expect.soft(r.cap(), `the cap at rest (start ${start})`).toBe(start + c.more);
			expect.soft(text, "the text as wide as it can be").toBe(c.text);
			expect.soft(r.pending(), "no frame asked once nothing is owed").toBe(0);
		});

	it("a gutter that widens by 20 in the first round the column is capped and pinned, with the scroller's first report: that round takes it, and the text gets the held width", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(HELD);
		const r = rig();
		r.start();
		expect(r.capped(), "capped at the start").toBe(true);
		const start = r.cap()!;
		expect(start, "the cap is the width plus the gutter").toBe(HELD + GUTTER);
		r.round(start, lay(start, GUTTER + 20, 0), ROOM - 0.4);
		expect(r.cap(), "that round takes the wider gutter").toBe(start + 20);
		const after = r.settle(10, GUTTER + 20, 0);
		expect.soft(after.text, "the text at the held width").toBe(HELD);
		expect.soft(r.cap(), "the cap holds").toBe(start + 20);
	});
});
