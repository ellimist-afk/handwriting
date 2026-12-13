/** A css-change under a taken-over view, a pen down or not, keeps the sizer cap of a theme that centres its lines. Rig: ColumnHoldCentred.test.ts :19-173 at 47652041, three edits. */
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
function rig(o: { theme: "default" | "centred"; readable?: boolean; gutter?: number; room?: number; lineWidth?: number; lineInset?: number; nested?: number; canvas: boolean; container?: object | null }) {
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
		...(o.container !== undefined ? { container: o.container } : {}),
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
		ov,
		/** A zoom takes the viewport over: the layout is the plugin's own (only the field is read on this path). */
		takeOver: () => { (ov as unknown as { viewportLayout: unknown }).viewportLayout = { parent: { clientWidth: 0, clientHeight: 0 } }; },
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

describe("a theme or snippet switch on a zoomed note keeps the sizer cap of a theme that centres its lines", () => {
	afterEach(() => vi.restoreAllMocks());

	it("control, not taken over: a css-change reads the chrome again and writes the same cap", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
		const r = rig({ theme: "centred", canvas: true });
		r.start();
		const want = r.written();
		expect(want.classes, "premise: the sizer cap is on at rest").toContain(HELD_SIZER_CLASS);
		expect(want.vars[CAP_SIZER_VAR], "premise: the sizer cap width is written").toBeDefined();
		r.cssChange();
		expect(r.written(), "not taken over, after a css-change: classes and widths as at rest").toEqual(want);
	});

	it("the view taken over by a zoom: a later ask keeps the cap, and a css-change keeps it too", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
		const r = rig({ theme: "centred", canvas: true });
		r.start();
		const want = r.written();
		expect(want.classes, "premise: the sizer cap is on at rest").toContain(HELD_SIZER_CLASS);
		expect(want.vars[CAP_SIZER_VAR], "premise: the sizer cap width is written").toBeDefined();
		r.takeOver();
		r.ask();
		expect(r.written(), "taken over, a plain ask: classes and widths as at rest").toEqual(want);
		r.cssChange();
		expect(r.written(), "taken over, after a css-change: classes and widths as at rest (the sizer cap and its width kept)").toEqual(want);
	});

	it("the view taken over, a pen down: a css-change and a later ask keep the cap; the column does not move before the lift", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
		const r = rig({ theme: "centred", canvas: true });
		r.start();
		const want = r.written();
		expect(want.classes, "premise: the sizer cap is on at rest").toContain(HELD_SIZER_CLASS);
		expect(want.vars[CAP_SIZER_VAR], "premise: the sizer cap width is written").toBeDefined();
		r.takeOver();
		// A pen down: the frame is locked, as the refresh reads it (scheduleViewportStyleRefresh, refreshViewportColumn).
		(r.ov as unknown as { frame: { locked: boolean } }).frame = { locked: true };
		r.cssChange();
		expect(r.written(), "taken over, a pen down, after a css-change: classes and widths as at rest (the sizer cap and its width kept)").toEqual(want);
		r.ask();
		expect(r.written(), "taken over, a pen down, a later ask after the css-change: classes and widths as at rest").toEqual(want);
	});
});
