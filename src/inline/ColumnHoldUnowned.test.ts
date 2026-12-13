/**
 * An overlay that never mounted (a hover pop-up's editor, a Canvas card's) sits in the overlay set beside the note's own,
 * so a theme or snippet switch and the Infinite Canvas toggle reach it too. It holds no column on that editor's pane (no
 * plugin class and no width written there) and asks no line signature. The note's own mounted pane takes the held width as
 * before.
 * Rig: a bare overlay on a pane that records its classes and variables; readable line length off, so the hold reads no
 * layout.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { columnCssChangeAll, instances, scrollExpansionEnabled, setScrollExpansionEnabled } from "./InkOverlayRegistry";

const HELD_CLASS = "handwriting-note-column-held";
const HOLD_VAR = "--handwriting-note-column-hold";
const WIDTH = 500.3;

/** container: the overlay's own element once mounted, null for one that never mounted. */
function rig(container: object | null, canvas: boolean) {
	const classes = new Set<string>(), vars = new Map<string, string>();
	let asks = 0;
	const pane = {
		classList: {
			add: (...c: string[]) => c.forEach((x) => classes.add(x)),
			remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
			toggle: (c: string, on?: boolean): boolean => { if (on ?? !classes.has(c)) classes.add(c); else classes.delete(c); return classes.has(c); },
			contains: (c: string) => classes.has(c),
		},
		style: { setProperty: (k: string, v: string) => { vars.set(k, v); }, removeProperty: (k: string) => vars.delete(k) },
	};
	const ov = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	Object.assign(ov as object, {
		view: { dom: { parentElement: pane, ownerDocument: { defaultView: {} } }, viewState: { mustMeasureContent: false }, requestMeasure: () => {} },
		filePath: () => "row9-unowned.md",
		canvasMode: canvas,
		container,
		requestLineSignature: () => { asks++; },
		syncPageGuideBox: () => {},
		scheduleRepaint: () => {},
		viewportLayout: null,
	});
	return { ov, written: () => ({ classes: [...classes].sort(), vars: Object.fromEntries([...vars].sort()) }), asks: () => asks };
}

describe("an overlay that never mounted holds no column on its editor's pane", () => {
	afterEach(() => vi.restoreAllMocks());

	it("a theme or snippet switch (the css-change fan-out): the never-mounted overlay's pane is left alone; the note's own pane takes the held width", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
		const own = rig({}, true), popup = rig(null, true);
		instances.add(own.ov); instances.add(popup.ov);
		try { columnCssChangeAll(); } finally { instances.delete(own.ov); instances.delete(popup.ov); }
		expect(own.written(), "control: the note's own mounted pane takes the held width").toEqual({ classes: [HELD_CLASS], vars: { [HOLD_VAR]: `${WIDTH}px` } });
		expect(popup.written(), "the never-mounted overlay's pane: no plugin class and no width written").toEqual({ classes: [], vars: {} });
		expect(popup.asks(), "the never-mounted overlay asks no line signature").toBe(0);
	});

	it("Infinite Canvas turned on (the global toggle): the never-mounted overlay's pane is left alone; the note's own pane takes the held width", () => {
		vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(WIDTH);
		expect(scrollExpansionEnabled, "premise: the canvas starts off").toBe(false);
		const own = rig({}, false), popup = rig(null, false);
		instances.add(own.ov); instances.add(popup.ov);
		try { setScrollExpansionEnabled(true); } finally { instances.delete(own.ov); instances.delete(popup.ov); setScrollExpansionEnabled(false); }
		expect(own.written(), "control: the note's own mounted pane takes the held width").toEqual({ classes: [HELD_CLASS], vars: { [HOLD_VAR]: `${WIDTH}px` } });
		expect(popup.written(), "the never-mounted overlay's pane: no plugin class and no width written").toEqual({ classes: [], vars: {} });
		expect(popup.asks(), "the never-mounted overlay asks no line signature").toBe(0);
	});
});
