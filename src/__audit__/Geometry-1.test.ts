import { afterAll, beforeAll, describe, expect, it } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { type App, type CachedMetadata, type Plugin, TFile } from "obsidian";
import { InkOverlayPlugin, setScrollExpansionEnabled } from "../inline/InkOverlay";
import {
	CanvasNoteOverride,
	NOTE_CANVAS_KEY,
	canvasForNote,
	onCanvasOverrideChanged,
	setCanvasNoteOverrideForTest,
} from "../inline/CanvasNoteOverride";
import { ScrollAxisGuard, surfaceExtents } from "../inline/SurfaceExtent";
import { FrontierCache } from "../inline/FrontierCache";
import { WheelZoomRun } from "../inline/WheelZoom";

type Fields = Record<string, unknown>;

const P_MENU = "geo1-menu.md";
const P_FM = "geo1-frontmatter.md";
const P_GLOBAL = "geo1-global.md";

const frontmatter = new Map<string, Record<string, unknown>>();
const files = new Map<string, TFile>();
let changedHandler: ((file: TFile, data: string, cache: CachedMetadata) => void) | null = null;

function installOverride(): CanvasNoteOverride {
	for (const path of [P_MENU, P_FM, P_GLOBAL]) {
		files.set(path, Object.assign(new TFile(), { path, extension: "md" }));
		frontmatter.set(path, { title: path });
	}
	const fmOf = (file: TFile) => frontmatter.get((file as unknown as { path: string }).path)!;
	const app = {
		metadataCache: {
			getFileCache: (file: TFile) => ({ frontmatter: fmOf(file) }),
			on: (_name: string, cb: typeof changedHandler) => { changedHandler = cb; return {}; },
		},
		fileManager: {
			processFrontMatter: async (file: TFile, fn: (fm: Record<string, unknown>) => void) => { fn(fmOf(file)); },
		},
		vault: {
			read: async () => "",
			getAbstractFileByPath: (path: string) => files.get(path) ?? null,
		},
	} as unknown as App;
	const override = new CanvasNoteOverride(app);
	override.start({ registerEvent: () => {}, register: () => {} } as unknown as Plugin);
	return override;
}

function makeScroller() {
	const classes = new Set<string>();
	let spacerLeft = -1;
	let spacerTop = -1;
	const scroller = {
		scrollLeft: 0,
		scrollTop: 0,
		clientWidth: 800,
		clientHeight: 600,
		get scrollWidth() { return Math.max(800, spacerLeft + 1); },
		get scrollHeight() { return Math.max(1000, spacerTop + 1); },
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
		classList: {
			add: (c: string) => { classes.add(c); },
			remove: (c: string) => { classes.delete(c); },
			contains: (c: string) => classes.has(c),
			toggle: (c: string, on?: boolean) => { const v = on ?? !classes.has(c); if (v) classes.add(c); else classes.delete(c); return v; },
		},
		setCssStyles: () => undefined,
		createDiv: () => ({
			parentElement: scroller,
			setCssStyles: (st: { left?: string; top?: string }) => {
				if (st.left !== undefined) spacerLeft = Number.parseFloat(st.left);
				if (st.top !== undefined) spacerTop = Number.parseFloat(st.top);
			},
		}),
	};
	return { scroller, classes, spacerLeft: () => spacerLeft };
}

function makeOverlay(path: string) {
	const { scroller, classes, spacerLeft } = makeScroller();
	const win = {
		setTimeout: () => 1,
		clearTimeout: () => undefined,
		requestAnimationFrame: () => 1,
		cancelAnimationFrame: () => undefined,
		getComputedStyle: (el: unknown) => ({
			position: "relative",
			overflowX: el === scroller && classes.has("handwriting-hscroll-axis") ? "auto" : "hidden",
			overflowY: "auto",
			getPropertyValue: () => "",
		}),
	};
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
	o.view = {
		state: { field: () => ({ file: { path } }) },
		dom: { ownerDocument: { defaultView: win } },
		scrollDOM: scroller,
		contentDOM: {
			parentElement: null,
			getBoundingClientRect: () => ({ left: 100, top: 0, right: 800, bottom: 1000, width: 700, height: 1000 }),
		},
	};
	o.canvasMode = false;
	o.router = { setCanvasMomentumDisabled: () => undefined };
	o.container = {};
	o.frame = { locked: false };
	o.builder = null;
	o.band = null;
	o.pinchPreview = false;
	o.pinchScrollAt = 0;
	o.pinchScaleNow = 1;
	o.wheelZoomRun = new WheelZoomRun();
	o.wheelZoomTimer = 0;
	o.camera = { snapshot: { x: 0, y: 0, zoom: 1 } };
	o.frontierCache = new FrontierCache();
	o.fontZoom = 1;
	o.cssScale = 1;
	o.cssWidth = 800;
	o.cssHeight = 600;
	o.viewportLayout = null;
	o.lastExtentInputs = null;
	o.spacer = null;
	o.spacerLeft = Number.NaN;
	o.spacerTop = Number.NaN;
	o.axisGuard = new ScrollAxisGuard();
	o.axisChecked = false;
	o.scrollPositionPatched = false;
	o.lastReach = null;
	o.extentFrontierSeen = new Map<string, number>();
	o.shrinkStepped = new Map<string, number>();
	o.shrinksSeen = new Map<string, number>();
	o.sidewaysView = null;
	o.bandMarginReleasePending = false;
	o.scrollExpansion = null;
	o.columnLeft = () => 100;
	o.documentTopUnpanned = () => 0;
	o.panY = () => 0;
	o.capturePaperOrigin = () => undefined;
	o.syncGridPaperBox = () => undefined;
	const repaints: string[] = [];
	o.scheduleRepaint = (why: string) => { repaints.push(why); };

	const filePath = () => (o.filePath as () => string | null).call(o);
	o.canvasMode = canvasForNote(filePath(), false);
	const off = onCanvasOverrideChanged((p) => { if (p === filePath()) (o.applyCanvasMode as () => void).call(o); });

	return {
		o,
		scroller,
		classes,
		repaints,
		unsubscribe: off,
		spacerLeft,
		repaint() {
			(o.updateExtent as (force?: boolean) => void).call(o);
			(o.updateExtent as (force?: boolean) => void).call(o, true);
		},
		modeOn: () => (o.canvasModeOn as () => boolean).call(o),
		hscroll: () => classes.has("handwriting-hscroll"),
		roomPastView: () => scroller.scrollWidth - scroller.clientWidth,
	};
}

let override: CanvasNoteOverride;
beforeAll(() => {
	override = installOverride();
	setCanvasNoteOverrideForTest(override);
});
afterAll(() => {
	setScrollExpansionEnabled(false);
	override.destroy();
});

describe("Geometry-1: per-note Infinite Canvas off keeps the sideways room it granted", () => {
	it("menu/command path: on for this note, then off for this note -> no sideways room left", async () => {
		expect(canvasForNote(P_MENU, false)).toBe(false);
		const r = makeOverlay(P_MENU);
		r.repaint();
		expect(r.modeOn()).toBe(false);
		expect(surfaceExtents.get(P_MENU).x).toBe(0);
		expect(r.hscroll()).toBe(false);

		expect(await override.saveForPath(P_MENU, true)).toBe(true);
		expect(r.modeOn()).toBe(true);
		expect(r.repaints).toContain("canvas-mode");
		r.repaint();
		const granted = surfaceExtents.get(P_MENU).x;
		expect(granted).toBeGreaterThan(0);
		expect(r.hscroll()).toBe(true);
		expect(r.roomPastView()).toBeGreaterThan(r.scroller.clientWidth);
		console.log(`[Geometry-1 menu] on: x grant ${granted}, spacer left ${r.spacerLeft()}, scrollWidth ${r.scroller.scrollWidth}, room past view ${r.roomPastView()}`);

		expect(await override.saveForPath(P_MENU, false)).toBe(true);
		expect(canvasForNote(P_MENU, false)).toBe(false);
		expect(r.modeOn()).toBe(false);
		r.repaint();
		console.log(`[Geometry-1 menu] off: x grant ${surfaceExtents.get(P_MENU).x}, owed ${surfaceExtents.owesShrinkX(P_MENU)}, hscroll ${r.hscroll()}, room past view ${r.roomPastView()}`);

		expect.soft(surfaceExtents.get(P_MENU).x, "x grant survives per-note Infinite Canvas off").toBe(0);
		expect.soft(r.hscroll(), "handwriting-hscroll still on after per-note off").toBe(false);
		expect.soft(r.roomPastView(), "sideways scroll room past the view after per-note off").toBe(0);
		r.unsubscribe();
	});

	it("frontmatter path: on, then handwriting-canvas: false typed into the frontmatter -> no sideways room left", async () => {
		const r = makeOverlay(P_FM);
		r.repaint();
		expect(await override.saveForPath(P_FM, true)).toBe(true);
		expect(r.modeOn()).toBe(true);
		r.repaint();
		expect(surfaceExtents.get(P_FM).x).toBeGreaterThan(0);
		expect(r.hscroll()).toBe(true);

		frontmatter.get(P_FM)![NOTE_CANVAS_KEY] = false;
		expect(changedHandler).not.toBeNull();
		changedHandler!(files.get(P_FM)!, "---\nhandwriting-canvas: false\n---\n", { frontmatter: frontmatter.get(P_FM) } as CachedMetadata);
		await Promise.resolve();
		await Promise.resolve();
		expect(canvasForNote(P_FM, false)).toBe(false);
		expect(r.modeOn()).toBe(false);
		r.repaint();
		console.log(`[Geometry-1 frontmatter] off: x grant ${surfaceExtents.get(P_FM).x}, hscroll ${r.hscroll()}, room past view ${r.roomPastView()}`);

		expect.soft(surfaceExtents.get(P_FM).x, "x grant survives frontmatter Infinite Canvas off").toBe(0);
		expect.soft(r.hscroll(), "handwriting-hscroll still on after frontmatter off").toBe(false);
		r.unsubscribe();
	});

	it("reopen: a fresh editor on the menu note (canvas off) must not come up with sideways room", () => {
		expect(canvasForNote(P_MENU, false)).toBe(false);
		const r = makeOverlay(P_MENU);
		expect(r.modeOn()).toBe(false);
		r.repaint();
		console.log(`[Geometry-1 reopen] x grant ${surfaceExtents.get(P_MENU).x}, spacer ${r.o.spacer ? "placed" : "none"}, hscroll ${r.hscroll()}, room past view ${r.roomPastView()}`);
		expect.soft(r.hscroll(), "reopened canvas-off note comes up with handwriting-hscroll").toBe(false);
		expect.soft(r.roomPastView(), "reopened canvas-off note has sideways room").toBe(0);
		r.unsubscribe();
	});

	it("CONTROL: the same rig through the GLOBAL setter shrinks the room back (machinery works)", () => {
		expect(canvasForNote(P_GLOBAL, false)).toBe(false);
		const r = makeOverlay(P_GLOBAL);
		r.repaint();
		setScrollExpansionEnabled(true);
		(r.o.applyCanvasMode as () => void).call(r.o);
		expect(r.modeOn()).toBe(true);
		r.repaint();
		expect(surfaceExtents.get(P_GLOBAL).x).toBeGreaterThan(0);
		expect(r.hscroll()).toBe(true);

		setScrollExpansionEnabled(false);
		(r.o.applyCanvasMode as () => void).call(r.o);
		expect(r.modeOn()).toBe(false);
		r.repaint();
		console.log(`[Geometry-1 control] global off: x grant ${surfaceExtents.get(P_GLOBAL).x}, hscroll ${r.hscroll()}, room past view ${r.roomPastView()}`);
		expect(surfaceExtents.get(P_GLOBAL).x).toBe(0);
		expect(r.hscroll()).toBe(false);
		expect(r.roomPastView()).toBe(0);
		r.unsubscribe();
	});
});
