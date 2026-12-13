/**
 * Where the held text column sits with Infinite Canvas on, against where the capped column sits with it off, and the
 * capped column's width after the canvas goes off again.
 *
 * Two theme models, pane-local px, the scroller's content box from 0, read off Obsidian 1.15.1 and Minimal 9.0.2:
 * - default: readable line length caps the sizer at --file-line-width (700) and centres it; the line-number gutter is in
 *   the flow before the content, so the content starts at the sizer's left plus the gutter; lines fill the content.
 * - centred lines (Minimal): the sizer and the content are the full pane (width and max-width 100%); the gutter is
 *   out of the flow, so the content starts at the sizer's left; each line, the title and Properties are centred in
 *   their box at min(line width, 88% of it).
 * Both themes centre a capped sizer with their auto margins. Pane classes and the two width variables are read the way
 * styles.css reads them: the held rule pins the content; the capped rule caps the content and, under readable line
 * length, the sizer; the held centred-sizer rule caps the sizer beside the held content.
 *
 * Cells drive the real applyColumnHold and watchColumnFit on a bare overlay with a fake ResizeObserver that reports what
 * changed size until nothing does. Sizes come back as a browser gives them: offsetWidth and clientWidth whole px,
 * rects and observer entries fractional.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { InkOverlayPlugin, inlineInk } from "./InkOverlay";

const HELD_CLASS = "handwriting-note-column-held";
const CAPPED_CLASS = "handwriting-note-column-capped";
const HELD_SIZER_CLASS = "handwriting-note-column-held-sizer";
const READABLE_CLASS = "is-readable-line-width";
const HOLD_VAR = "--handwriting-note-column-hold";
const CAP_SIZER_VAR = "--handwriting-note-column-cap-sizer";
const FILE_LINE_WIDTH = 700;
// The note's width and the pane on the rig window (1440 x 860, sidebars collapsed).
const WIDTH = 500.3;
const ROOM = 969.9;

type Entry = { target: unknown; contentRect: { width: number }; borderBoxSize?: Array<{ inlineSize: number }> };
type Rect = { left: number; right: number; width: number; top: number; bottom: number; height: number };

class FakeElement {}

const rect = (left: number, width: number): Rect => ({ left, right: left + width, width, top: 0, bottom: 20, height: 20 });

/** lineInset: the note's own lines start that far inside the content. nested: a nested editor's line, that far inside the content, comes before the note's first line. */
function rig(o: { theme: "default" | "centred"; readable?: boolean; gutter?: number; room?: number; lineWidth?: number; lineInset?: number; nested?: number; canvas: boolean }) {
	(globalThis as unknown as { HTMLElement: unknown }).HTMLElement ??= FakeElement;
	const El = (globalThis as unknown as { HTMLElement: new () => object }).HTMLElement;
	const readable = o.readable ?? true;
	const room = o.room ?? ROOM;
	const centred = o.theme === "centred";
	const gutter = centred ? 0 : o.gutter ?? 45;
	const lineWidth = o.lineWidth ?? 480;
	const vars = new Map<string, string>();
	const classes = new Set<string>(readable ? [READABLE_CLASS] : []);
	const writes: Array<[string, string]> = [];
	// The note's tab at the back: its leaf is display none, so every box reads 0.
	let hidden = false;
	const boxOf = (left: number, width: number): Rect => (hidden ? rect(0, 0) : rect(left, width));
	const pane = {
		classList: {
			add: (...c: string[]) => c.forEach((x) => classes.add(x)),
			remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
			toggle: (c: string, on?: boolean): boolean => {
				if (on ?? !classes.has(c)) classes.add(c);
				else classes.delete(c);
				return classes.has(c);
			},
			contains: (c: string) => classes.has(c),
		},
		style: {
			setProperty: (k: string, v: string) => { vars.set(k, v); writes.push([k, v]); },
			removeProperty: (k: string) => vars.delete(k),
		},
	};
	const px = (k: string): number | null => (vars.has(k) ? Number.parseFloat(vars.get(k)!) : null);
	const held = (): boolean => classes.has(HELD_CLASS);
	const capVar = (): number | null => {
		if (!readable) return null;
		const sizerCapped = classes.has(CAPPED_CLASS) || (held() && classes.has(HELD_SIZER_CLASS));
		return sizerCapped ? px(CAP_SIZER_VAR) ?? px(HOLD_VAR) : null;
	};
	const sizerWidth = (): number => {
		if (!readable) return room;
		const cap = capVar();
		return Math.min(room, cap ?? (centred ? room : FILE_LINE_WIDTH));
	};
	const sizerLeft = (): number => (readable ? (room - sizerWidth()) / 2 : 0);
	const contentWidth = (): number => {
		if (held()) return px(HOLD_VAR)!;
		const box = sizerWidth() - gutter;
		if (classes.has(CAPPED_CLASS)) return Math.min(box, px(HOLD_VAR)!);
		return readable && !centred ? Math.min(box, FILE_LINE_WIDTH) : box;
	};
	const contentLeft = (): number => sizerLeft() + gutter;
	// A centred-lines theme centres each line in the content at min(line width, 88%); the default theme's lines fill it.
	const centredIn = (box: number): number => (centred && readable ? Math.min(lineWidth, 0.88 * box) : box);
	const textLeft = (): number => contentLeft() + (contentWidth() - centredIn(contentWidth())) / 2;
	const titleLeft = (): number => sizerLeft() + (sizerWidth() - centredIn(sizerWidth())) / 2;
	const inset = o.lineInset ?? 0;
	const line = { getBoundingClientRect: () => boxOf(textLeft() + inset, centredIn(contentWidth()) - inset) };
	const nestedLine = { getBoundingClientRect: () => boxOf(contentLeft() + (o.nested ?? 0), 100) };
	const sizer = Object.assign(new El(), {});
	Object.defineProperty(sizer, "offsetWidth", { get: () => (hidden ? 0 : Math.round(sizerWidth())) });
	Object.defineProperty(sizer, "offsetLeft", { get: () => Math.round(sizerLeft()) });
	Object.defineProperty(sizer, "getBoundingClientRect", { value: () => boxOf(sizerLeft(), sizerWidth()) });
	const content = {
		get offsetWidth() { return hidden ? 0 : Math.round(contentWidth()); },
		getBoundingClientRect: () => boxOf(contentLeft(), contentWidth()),
		// Any depth, a nested editor's line is found first; among the content's own children only the note's lines are.
		querySelector: (sel: string) => (!sel.includes("cm-line") ? null : o.nested !== undefined && !sel.includes(":scope >") ? nestedLine : line),
		closest: (sel: string) => (sel === ".cm-sizer" ? sizer : null),
	};
	const scroller = { get clientWidth() { return hidden ? 0 : Math.round(room); }, getBoundingClientRect: () => boxOf(0, room) };
	const last = new Map<unknown, number>();
	let observer: { cb: (e: Entry[]) => void } | null = null;
	class RO {
		cb: (e: Entry[]) => void;
		constructor(cb: (e: Entry[]) => void) { this.cb = cb; observer = this; }
		observe(t: unknown): void { last.set(t, -1); }
		unobserve(t: unknown): void { last.delete(t); }
		disconnect(): void { last.clear(); }
	}
	const win = {
		ResizeObserver: RO,
		getComputedStyle: () => ({ paddingLeft: "0", paddingRight: "0", getPropertyValue: () => "" }),
		requestAnimationFrame: (f: () => void) => { f(); return 0; },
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
		filePath: () => "gutter.md",
		canvasMode: o.canvas,
		requestLineSignature: () => {},
		viewportLayout: null,
	});
	const settle = (): void => {
		for (let i = 0; i < 8; i++) {
			const entries: Entry[] = [];
			for (const [t, w] of [[scroller, hidden ? 0 : room], [sizer, hidden ? 0 : sizerWidth()], [content, hidden ? 0 : contentWidth()]] as const) {
				if (!last.has(t) || last.get(t) === w) continue;
				last.set(t, w);
				entries.push(t === scroller ? { target: t, contentRect: { width: w } } : { target: t, contentRect: { width: w }, borderBoxSize: [{ inlineSize: w }] });
			}
			if (entries.length === 0) return;
			observer!.cb(entries);
		}
		throw new Error("the layout did not come to rest in 8 observer rounds");
	};
	const reads = () => ({ sizerLeft: sizerLeft(), sizerRight: sizerLeft() + sizerWidth(), text: textLeft(), title: titleLeft(), textWidth: contentWidth() });
	return {
		start: () => { ov.applyColumnHold(); settle(); },
		canvas: (on: boolean) => { (ov as unknown as { canvasMode: boolean }).canvasMode = on; ov.applyColumnHold(); settle(); },
		/** The note's tab to the back or the front; nothing is asked. */
		tab: (front: boolean) => { hidden = !front; },
		/** A theme or snippet switch as the plugin hears it. */
		cssChange: () => { ov.columnCssChanged(); settle(); },
		/** Any later ask of the hold. */
		ask: () => { ov.applyColumnHold(); settle(); },
		reads,
		firstCapWritten: (): number | null => {
			const w = writes.find(([k]) => k === CAP_SIZER_VAR);
			return w ? Number.parseFloat(w[1]) : null;
		},
		written: () => ({ classes: [...classes].filter((c) => c !== READABLE_CLASS).sort(), vars: Object.fromEntries([...vars].sort()) }),
	};
}

const near = (a: number, b: number, what: string): void => {
	expect(Math.abs(a - b), `${what}: ${a} against ${b}`).toBeLessThanOrEqual(1);
};

describe("the capped column after Infinite Canvas goes on and off again", () => {
	afterEach(() => vi.restoreAllMocks());

	it("default theme: canvas on then off, the sizer is capped at the note's width plus the gutter, as when the note opened with the canvas off", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
		const fresh = rig({ theme: "default", canvas: false });
		fresh.start();
		const first = fresh.reads();
		near(first.sizerRight - first.sizerLeft, WIDTH + 45, "canvas off at open: sizer width");
		const r = rig({ theme: "default", canvas: true });
		r.start();
		r.canvas(false);
		const back = r.reads();
		near(back.sizerLeft, first.sizerLeft, "sizer left after on then off");
		near(back.sizerRight, first.sizerRight, "sizer right after on then off");
		near(back.textWidth, WIDTH, "text column width after on then off");
	});

	it("default theme: a gutter with a fraction of a px, the first cap written already carries it", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
		const r = rig({ theme: "default", gutter: 45.4, canvas: false });
		r.start();
		expect(r.firstCapWritten(), "first sizer cap written").toBeCloseTo(WIDTH + 45.4, 3);
		expect(r.reads().textWidth, "text column width at rest").toBeCloseTo(WIDTH, 3);
	});
});

describe("the held column with Infinite Canvas on sits where the capped column sits with it off", () => {
	afterEach(() => vi.restoreAllMocks());

	it("a theme that centres its own lines: sizer, first line and title with the canvas on match the canvas off", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
		const off = rig({ theme: "centred", canvas: false });
		off.start();
		const want = off.reads();
		// The canvas-off rest as measured on the rig, pane-local (pane left 44): sizer 278.8..779.1, text 308.8.
		near(want.sizerLeft, 278.8 - 44, "canvas off: sizer left");
		near(want.text, 308.8 - 44, "canvas off: first line");
		const on = rig({ theme: "centred", canvas: true });
		on.start();
		const got = on.reads();
		near(got.sizerLeft, want.sizerLeft, "canvas on: sizer left");
		near(got.sizerRight, want.sizerRight, "canvas on: sizer right");
		near(got.text, want.text, "canvas on: first line");
		near(got.title, want.title, "canvas on: title");
		near(got.textWidth, WIDTH, "canvas on: text column width");
	});

	it("a theme that centres its own lines: off, on, off, on, every read matches the first canvas-off read", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
		const r = rig({ theme: "centred", canvas: false });
		r.start();
		const want = r.reads();
		for (const [i, on] of [true, false, true].entries()) {
			r.canvas(on);
			const got = r.reads();
			const what = `step ${i + 1}, canvas ${on ? "on" : "off"}`;
			near(got.sizerLeft, want.sizerLeft, `${what}: sizer left`);
			near(got.sizerRight, want.sizerRight, `${what}: sizer right`);
			near(got.text, want.text, `${what}: first line`);
			near(got.textWidth, WIDTH, `${what}: text column width`);
		}
	});

	for (const arm of ["a css-change", "the canvas off then on"] as const)
		it(`a theme that centres its own lines, ${arm} while the pane has no box: the next ask with the box back writes the sizer cap`, () => {
			vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
			const r = rig({ theme: "centred", canvas: true });
			r.start();
			const want = r.reads();
			expect(r.written().classes, "premise: the sizer cap is on at rest").toContain(HELD_SIZER_CLASS);
			r.tab(false);
			if (arm === "a css-change") r.cssChange();
			else { r.canvas(false); r.canvas(true); }
			r.tab(true);
			r.ask();
			const got = r.reads();
			expect(r.written().classes, "the sizer cap is on with the box back").toContain(HELD_SIZER_CLASS);
			near(got.sizerLeft, want.sizerLeft, "sizer left");
			near(got.sizerRight, want.sizerRight, "sizer right");
			near(got.text, want.text, "first line");
		});

	// Guards, green on the base too: the default theme's held column is not moved, and readable line length off is left alone.
	for (const room of [ROOM, 600])
		it(`default theme, pane ${room} px: the canvas on writes the held width and nothing else`, () => {
			vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
			const r = rig({ theme: "default", room, canvas: true });
			r.start();
			expect(r.written()).toEqual({ classes: [HELD_CLASS], vars: { [HOLD_VAR]: `${WIDTH}px` } });
			near(r.reads().sizerRight - r.reads().sizerLeft, Math.min(room, FILE_LINE_WIDTH), "sizer width as the theme gives it");
		});

	it("default theme, pane 600 px, a nested editor's line before the note's first line: the canvas on writes the held width and nothing else", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
		const r = rig({ theme: "default", room: 600, nested: 30, canvas: true });
		r.start();
		expect(r.written()).toEqual({ classes: [HELD_CLASS], vars: { [HOLD_VAR]: `${WIDTH}px` } });
	});

	it("default theme, a pane wider than its sizer, the note's lines inset in the content: the canvas on writes the held width and nothing else", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
		const r = rig({ theme: "default", lineInset: 30, canvas: true });
		r.start();
		expect(r.written()).toEqual({ classes: [HELD_CLASS], vars: { [HOLD_VAR]: `${WIDTH}px` } });
	});

	it("a theme that centres its own lines, readable line length off: the canvas on writes the held width and nothing else", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
		const r = rig({ theme: "centred", readable: false, canvas: true });
		r.start();
		expect(r.written()).toEqual({ classes: [HELD_CLASS], vars: { [HOLD_VAR]: `${WIDTH}px` } });
	});
});
