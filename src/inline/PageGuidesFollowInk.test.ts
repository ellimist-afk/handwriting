/**
 * The page guides follow the note's ink at rest: after any change to the ink, the guides equal what a sync gives.
 *
 * Rig: the real InkOverlayPlugin off its prototype, with the real updateExtent (the repaint's last step),
 * syncPageGuideBox, followPageGuideInk, writePageGuidePan, capturePaperOrigin, inkReach, FrontierCache and the
 * shared ink store. Stubbed: layout readers, the left reserve, the scroll axis guard and the reach measure (none
 * touches the guides), and noteStrokes/freeStrokes (the store's list; one cell adds a group's shown move).
 */
import { afterEach, describe, expect, it } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;
if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === "undefined") {
	(globalThis as { HTMLElement?: unknown }).HTMLElement = class ProbeHTMLElement {};
}

import type { InkStroke } from "../ink/Stroke";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { FrontierCache } from "./FrontierCache";
import { WheelZoomRun } from "./WheelZoom";
import { initEmbedInkPrintPaper } from "./EmbedInkPrint";
import { pageGuideFrame } from "./PageGuides";

type Fields = Record<string, unknown>;
type Call = (...args: unknown[]) => unknown;

interface FakeEl {
	cls: string;
	parentElement: unknown;
	w: number; h: number; left: number; top: number;
	props: Map<string, string>;
	readonly nextElementSibling: unknown;
	classList: { add(c: string): void; remove(c: string): void; toggle(c: string, on?: boolean): void; contains(c: string): boolean };
	setCssStyles(st: Record<string, string>): void;
	style: { transform: string; setProperty(n: string, v: string): void; removeProperty(n: string): void };
	remove(): void;
}

const LETTER = { pageSize: "Letter", landscape: false, margin: "0", downscalePercent: 100 };
const COLUMN = 600, TEXT_FOOT = 1500, CONTENT_H = 2500;
let notes = 0;

function stroke(id: string, x: number, y: number, w: number, h: number): InkStroke {
	return {
		id, color: "#000", width: 2, tool: "pen", createdAt: 1,
		points: [{ x, y, pressure: 0.5, t: 0 }, { x: x + w, y: y + h, pressure: 0.5, t: 8 }],
		bbox: { x, y, width: w, height: h },
	} as InkStroke;
}

/** One pane on the note `path`: Infinite Canvas on, a 600 px column, the text's foot at 1500. */
function makePane(path: string) {
	const state = { writes: 0, syncs: 0 };
	const H = (globalThis as unknown as { HTMLElement: { prototype: object } }).HTMLElement;
	const sizer = Object.create(H.prototype) as Record<string, unknown>;
	Object.defineProperties(sizer, {
		offsetTop: { get: () => 0 }, offsetLeft: { get: () => 0 },
		offsetWidth: { get: () => 700 }, offsetHeight: { get: () => CONTENT_H },
		nextElementSibling: { get: () => null },
		style: { value: { transform: "" } },
	});
	const children: unknown[] = [sizer];
	const els: FakeEl[] = [];
	const makeEl = (cls: string): FakeEl => {
		const props = new Map<string, string>();
		const classes = new Set<string>([cls]);
		let t = "";
		const el: FakeEl = {
			cls, parentElement: null, w: 0, h: 0, left: Number.NaN, top: Number.NaN, props,
			get nextElementSibling() { const i = children.indexOf(el); return i >= 0 ? children[i + 1] ?? null : null; },
			classList: {
				add: c => { classes.add(c); }, remove: c => { classes.delete(c); },
				toggle: (c, on) => { if (on ?? !classes.has(c)) classes.add(c); else classes.delete(c); },
				contains: c => classes.has(c),
			},
			setCssStyles(st) {
				if (cls === "handwriting-page-guides") state.writes++;
				if (st.width !== undefined) el.w = Number.parseFloat(st.width);
				if (st.height !== undefined) el.h = Number.parseFloat(st.height);
				if (st.left !== undefined) el.left = Number.parseFloat(st.left);
				if (st.top !== undefined) el.top = Number.parseFloat(st.top);
			},
			style: {
				get transform() { return t; }, set transform(v: string) { t = v; },
				setProperty: (n, v) => { if (cls === "handwriting-page-guides") state.writes++; props.set(n, v); },
				removeProperty: n => { props.delete(n); },
			},
			remove() { const i = children.indexOf(el); if (i >= 0) children.splice(i, 1); el.parentElement = null; },
		};
		els.push(el);
		return el;
	};
	const live = (cls: string): FakeEl | undefined => els.find(e => e.cls === cls && e.parentElement);
	const scroller = {
		isConnected: true, scrollLeft: 0, scrollTop: 0, clientWidth: 800, clientHeight: 600, clientTop: 0, clientLeft: 0,
		get firstElementChild() { return children[0] ?? null; },
		get firstChild() { return children[0] ?? null; },
		get scrollWidth() { return Math.max(800, 700, (live("handwriting-surface-extent")?.left ?? -1) + 1); },
		get scrollHeight() { return Math.max(600, CONTENT_H, (live("handwriting-surface-extent")?.top ?? -1) + 1); },
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
		classList: { add: () => undefined, remove: () => undefined, contains: () => false, toggle: () => false },
		style: { setProperty: () => undefined, removeProperty: () => undefined },
		setCssStyles: () => undefined,
		insertBefore(node: FakeEl, ref: unknown) {
			const at = children.indexOf(node); if (at >= 0) children.splice(at, 1);
			const i = ref ? children.indexOf(ref) : children.length;
			children.splice(i < 0 ? children.length : i, 0, node);
			node.parentElement = scroller;
		},
		createDiv({ cls }: { cls: string }) { const el = makeEl(cls); children.push(el); el.parentElement = scroller; return el; },
	};
	const win = {
		devicePixelRatio: 1, setTimeout: () => 1, clearTimeout: () => undefined,
		requestAnimationFrame: () => 1, cancelAnimationFrame: () => undefined,
		getComputedStyle: () => ({ position: "relative", overflowX: "hidden", overflowY: "auto", fontSize: "16px", paddingTop: "0px", getPropertyValue: () => "" }),
	};
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
	o.view = {
		state: { field: () => ({ file: { path } }), doc: { length: 1 } },
		dom: { isConnected: true, ownerDocument: { defaultView: win, body: {} } },
		scrollDOM: scroller,
		contentDOM: { parentElement: null, children: [], getBoundingClientRect: () => ({ left: 100, top: 0, right: 800, bottom: CONTENT_H, width: 700, height: CONTENT_H }) },
		lineBlockAt: () => ({ from: 0, to: 1, top: TEXT_FOOT - 20, bottom: TEXT_FOOT, height: 20 }),
		documentTop: 0, scaleX: 1, scaleY: 1,
	};
	o.canvasMode = true;
	o.mode = "ink";
	o.container = { offsetWidth: 800, setCssStyles: () => undefined, getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }) };
	o.frame = { locked: false };
	o.pinchPreview = false;
	o.pinchScrollAt = 0;
	o.pinchScaleNow = 1;
	o.wheelZoomRun = new WheelZoomRun();
	let cam = { x: 0, y: 0, zoom: 1 };
	o.camera = {
		get snapshot() { return { ...cam }; },
		get x() { return cam.x; }, get y() { return cam.y; }, get zoom() { return cam.zoom; },
		setState: (x: number, y: number, zoom: number) => { cam = { x, y, zoom }; },
	};
	o.frontierCache = new FrontierCache();
	o.fontZoom = 1;
	o.cssScale = 1;
	o.scale = 1;
	o.cssWidth = 800;
	o.cssHeight = 600;
	o.dpr = 1;
	o.viewportLayout = { columnBox: COLUMN, externalScale: 1, height: 600 };
	o.lastExtentInputs = null;
	o.spacer = null;
	o.spacerLeft = Number.NaN;
	o.spacerTop = Number.NaN;
	o.scrollPositionPatched = false;
	o.lastReach = null;
	o.extentFrontierSeen = new Map<string, number>();
	o.shrinkStepped = new Map<string, number>();
	o.shrinksSeen = new Map<string, number>();
	o.sidewaysView = null;
	o.bandMarginReleasePending = false;
	o.scrollExpansion = null;
	o.leftReserveHeld = 0;
	o.paperKindWatch = [];
	o.paperGridBox = null;
	o.paperGridBoxSize = null;
	o.paperGridBoxPanX = "";
	o.paperPanWritten = null;
	o.paperOriginLayout = null;
	o.paperOriginLeft = null;
	o.pageGuideBox = null;
	o.pageGuideBoxKey = null;
	o.pageGuidesPreviewing = false;
	o.pageGuideArea = null;
	o.pageGuidePanWritten = null;
	o.shownMoves = 0;
	// The note's strokes as this pane shows them: the store's, a group's shown move added for its members.
	const shown = { ids: new Set<string>(), dy: 0 };
	const asShown = (p: string): readonly InkStroke[] => {
		const list = inlineInk.strokes(p);
		if (shown.dy === 0) return list;
		return list.map(s => (shown.ids.has(s.id) ? stroke(s.id, s.bbox.x, s.bbox.y + shown.dy, s.bbox.width, s.bbox.height) : s));
	};
	o.noteStrokes = asShown;
	o.freeStrokes = (p: string) => inlineInk.strokes(p);
	o.lineAnchorState = { follow: { memberMap: new Map() } };
	o.columnLeft = () => 100;
	o.documentTopUnpanned = () => 0;
	o.panX = () => 0;
	o.panY = () => 0;
	o.holdLeftReserve = () => 0;
	o.ensureScrollableAxis = () => undefined;
	o.measureReach = () => undefined;
	o.releaseBandMargin = () => undefined;
	o.scheduleRepaint = () => undefined;
	const proto = InkOverlayPlugin.prototype as unknown as Record<string, Call>;
	o.syncPageGuideBox = function (this: unknown) { state.syncs++; return proto.syncPageGuideBox!.call(this); };
	const call = (name: string, ...args: unknown[]): unknown => (o[name] as Call).call(o, ...args);
	const box = () => live("handwriting-page-guides");
	/** The box as it stands: its edges, its height and its pitch. */
	const read = () => { const b = box(); return b ? { left: b.left, top: b.top, h: b.h, w: b.w, pitch: b.props.get("--handwriting-page-guide-pitch") } : null; };
	return {
		o, state, call, box, read, shown,
		/** Mount: the first forced pass, which puts the spacer and the box up. */
		mount() { call("updateExtent", true); },
		/** The repaint's last step: what every repaint after an ink change ends with. */
		repaint() { call("updateExtent"); },
		/** What a sync gives now, without touching the box this pane shows. */
		syncGives() {
			const before = read(), writes = state.writes, syncs = state.syncs;
			call("syncPageGuideBox");
			const now = read();
			state.writes = writes;
			state.syncs = syncs;
			return { before, now };
		},
		spacerAt: () => ({ left: o.spacerLeft as number, top: o.spacerTop as number }),
	};
}

function freshPath(): string { notes++; return `guides-follow-${notes}.md`; }

/** The printed page the export decides on for these strokes: pages, pitch. */
function printed(strokes: readonly InkStroke[]) {
	return pageGuideFrame(COLUMN, strokes, 1, TEXT_FOOT, LETTER)!;
}

const IN_TEXT = () => stroke("in-text", 40, 100, 400, 200);
const ABOVE = () => stroke("above", 40, -220, 400, 300);

afterEach(() => { initEmbedInkPrintPaper(null); });

describe("the guides follow the ink at rest", () => {
	it("ink drawn above the text inside the granted room: export 1 page, guides 1 page", () => {
		initEmbedInkPrintPaper(() => LETTER);
		const path = freshPath();
		inlineInk.commit(path, IN_TEXT());
		const p = makePane(path);
		p.mount();
		expect(printed(inlineInk.strokes(path)).pages, "before: the export prints two pages").toBe(2);
		const pitch2 = printed(inlineInk.strokes(path)).pitch;
		expect(p.read()!.h, "before: guides two pages").toBeCloseTo(2 * pitch2, 2);
		const spacer = p.spacerAt();
		inlineInk.commit(path, ABOVE());
		p.repaint();
		expect(p.spacerAt(), "inside the granted room: the spacer did not move").toEqual(spacer);
		const want = printed(inlineInk.strokes(path));
		expect(want.pages, "after: the export prints one page").toBe(1);
		expect(p.read()!.h, "after: guides one page").toBeCloseTo(want.pitch, 2);
		expect(p.read()!.top, "after: the top at the pad and the reach above the text").toBeCloseTo(want.top, 3);
		const { before, now } = p.syncGives();
		expect(before, "the guides are what a sync gives").toEqual(now);
	});

	it("a move at the same stroke count (lasso move, reshape): the guides follow", () => {
		initEmbedInkPrintPaper(() => LETTER);
		const path = freshPath();
		inlineInk.commit(path, IN_TEXT());
		inlineInk.commit(path, stroke("low", 40, 400, 260, 100));
		const p = makePane(path);
		p.mount();
		expect(printed(inlineInk.strokes(path)).pages, "before: two pages").toBe(2);
		const spacer = p.spacerAt(), list = inlineInk.strokes(path), count = list.length;
		inlineInk.moveStrokes(path, ["low"], 0, -620);
		expect(inlineInk.strokes(path).length, "same count").toBe(count);
		expect(inlineInk.strokes(path), "same list, moved in place").toBe(list);
		p.repaint();
		expect(p.spacerAt(), "the spacer did not move").toEqual(spacer);
		const want = printed(inlineInk.strokes(path));
		expect(want.pages, "after: one page").toBe(1);
		expect(p.read()!.h, "guides one page").toBeCloseTo(want.pitch, 2);
		const { before, now } = p.syncGives();
		expect(before, "the guides are what a sync gives").toEqual(now);
	});

	it("ink removed (erase, cut, undo): the guides go back to the text's pages", () => {
		initEmbedInkPrintPaper(() => LETTER);
		const path = freshPath();
		inlineInk.commit(path, IN_TEXT());
		inlineInk.commit(path, stroke("above", 40, -220, 260, 300));
		const p = makePane(path);
		p.mount();
		expect(printed(inlineInk.strokes(path)).pages, "before: one page").toBe(1);
		const spacer = p.spacerAt();
		inlineInk.applyRemove(path, ["above"]);
		p.repaint();
		expect(p.spacerAt(), "the spacer did not move").toEqual(spacer);
		const want = printed(inlineInk.strokes(path));
		expect(want.pages, "after: two pages").toBe(2);
		expect(p.read()!.h, "guides two pages").toBeCloseTo(2 * want.pitch, 2);
		const { before, now } = p.syncGives();
		expect(before, "the guides are what a sync gives").toEqual(now);
	});

	it("the file read in again: a new list of as many strokes, no edit counted; the guides follow", () => {
		initEmbedInkPrintPaper(() => LETTER);
		const path = freshPath();
		inlineInk.commit(path, IN_TEXT());
		inlineInk.commit(path, stroke("low", 40, 400, 260, 100));
		const p = makePane(path);
		p.mount();
		const generation = inlineInk.generation(path);
		// An adoption puts the read page's list in place of the record's: same count, edit count unchanged.
		inlineInk.record(path).strokes = [IN_TEXT(), stroke("low", 40, -220, 260, 100)];
		expect(inlineInk.generation(path), "no edit counted").toBe(generation);
		p.repaint();
		const want = printed(inlineInk.strokes(path));
		expect(want.pages, "after: one page").toBe(1);
		expect(p.read()!.h, "guides one page").toBeCloseTo(want.pitch, 2);
		const { before, now } = p.syncGives();
		expect(before, "the guides are what a sync gives").toEqual(now);
	});

	it("ink drawn in another pane on the same note: this pane's guides follow on its own repaint", () => {
		initEmbedInkPrintPaper(() => LETTER);
		const path = freshPath();
		inlineInk.commit(path, IN_TEXT());
		const a = makePane(path), b = makePane(path);
		a.mount();
		b.mount();
		inlineInk.commit(path, ABOVE());
		a.repaint();
		b.repaint();
		const want = printed(inlineInk.strokes(path));
		expect(want.pages, "one page").toBe(1);
		expect(b.read()!.h, "the other pane: guides one page").toBeCloseTo(want.pitch, 2);
		const { before, now } = b.syncGives();
		expect(before, "the other pane's guides are what a sync gives").toEqual(now);
	});

	it("an attached group shown moved (no stroke changed): the guides follow the ink as shown", () => {
		initEmbedInkPrintPaper(() => LETTER);
		const path = freshPath();
		inlineInk.commit(path, IN_TEXT());
		inlineInk.commit(path, stroke("member", 40, 400, 260, 100));
		const p = makePane(path);
		p.mount();
		const generation = inlineInk.generation(path);
		p.shown.ids.add("member");
		p.shown.dy = -620;
		p.o.shownMoves = (p.o.shownMoves as number) + 1;
		p.repaint();
		expect(inlineInk.generation(path), "no stroke changed").toBe(generation);
		const want = printed((p.o.noteStrokes as (x: string) => readonly InkStroke[])(path));
		expect(want.pages, "as shown: one page").toBe(1);
		expect(p.read()!.h, "guides one page").toBeCloseTo(want.pitch, 2);
		const { before, now } = p.syncGives();
		expect(before, "the guides are what a sync gives").toEqual(now);
	});
});

describe("never on a pen sample or a preview frame", () => {
	it("under a stroke's lock: nothing read or written; the pass after the lift follows", () => {
		initEmbedInkPrintPaper(() => LETTER);
		const path = freshPath();
		inlineInk.commit(path, IN_TEXT());
		const p = makePane(path);
		p.mount();
		const was = p.read(), writes = p.state.writes, syncs = p.state.syncs;
		(p.o.frame as { locked: boolean }).locked = true;
		inlineInk.commit(path, ABOVE());
		p.repaint();
		expect(p.state.syncs, "no sync under the lock").toBe(syncs);
		expect(p.state.writes, "no write under the lock").toBe(writes);
		expect(p.read(), "the box as it was").toEqual(was);
		(p.o.frame as { locked: boolean }).locked = false;
		p.repaint();
		expect(p.state.syncs, "one sync after the lift").toBe(syncs + 1);
		expect(p.read()!.h, "guides one page").toBeCloseTo(printed(inlineInk.strokes(path)).pitch, 2);
	});

	it("under a preview: nothing written; the pass at rest follows", () => {
		initEmbedInkPrintPaper(() => LETTER);
		const path = freshPath();
		inlineInk.commit(path, IN_TEXT());
		const p = makePane(path);
		p.mount();
		const was = p.read(), writes = p.state.writes;
		p.o.pinchPreview = true;
		inlineInk.commit(path, ABOVE());
		p.o.pinchScrollAt = performance.now();
		p.repaint();
		p.o.pinchScrollAt = 0;
		p.repaint();
		expect(p.state.writes, "no write on a preview frame").toBe(writes);
		expect(p.read(), "the box as it was").toEqual(was);
		p.o.pinchPreview = false;
		p.repaint();
		expect(p.read()!.h, "at rest: guides one page").toBeCloseTo(printed(inlineInk.strokes(path)).pitch, 2);
	});
});

describe("the cost: one sync a commit, none a scroll", () => {
	it("one commit, one sync; scrolled frames after it, none; a commit that moves the spacer, still one", () => {
		initEmbedInkPrintPaper(() => LETTER);
		const path = freshPath();
		inlineInk.commit(path, IN_TEXT());
		const p = makePane(path);
		p.mount();
		const s0 = p.state.syncs;
		inlineInk.commit(path, ABOVE());
		p.repaint();
		p.call("updateExtent", true);
		expect(p.state.syncs, "one sync for the commit").toBe(s0 + 1);
		const camera = p.o.camera as { setState(x: number, y: number, z: number): void };
		for (let i = 1; i <= 5; i++) { camera.setState(0, 40 * i, 1); p.repaint(); }
		expect(p.state.syncs, "no sync on a scrolled frame").toBe(s0 + 1);
		const spacer = p.spacerAt();
		inlineInk.commit(path, stroke("far", 40, 6000, 300, 100));
		p.repaint();
		expect(p.spacerAt(), "this commit moved the spacer").not.toEqual(spacer);
		expect(p.state.syncs, "still one sync for this commit").toBe(s0 + 2);
	});

	it("a reload in flight: each read of the list is a new array of the same strokes; no sync for it", () => {
		initEmbedInkPrintPaper(() => LETTER);
		const path = freshPath();
		inlineInk.commit(path, IN_TEXT());
		const p = makePane(path);
		p.mount();
		const s0 = p.state.syncs;
		inlineInk.record(path).reloading = true;
		expect(inlineInk.strokes(path), "a new array each read").not.toBe(inlineInk.strokes(path));
		const camera = p.o.camera as { setState(x: number, y: number, z: number): void };
		for (let i = 1; i <= 5; i++) { camera.setState(0, 40 * i, 1); p.repaint(); }
		inlineInk.record(path).reloading = false;
		expect(p.state.syncs, "no sync while the same strokes are read again").toBe(s0);
	});

	it("RESULT: a sync's time on a 2,000 stroke note, and the syncs one commit makes", () => {
		initEmbedInkPrintPaper(() => LETTER);
		const path = freshPath();
		for (let i = 0; i < 2000; i++) inlineInk.commit(path, stroke(`s${i}`, 40 + (i % 40) * 10, 60 + Math.floor(i / 40) * 28, 60, 20));
		const p = makePane(path);
		p.mount();
		const times: number[] = [];
		for (let i = 0; i < 30; i++) {
			const t0 = performance.now();
			p.call("syncPageGuideBox");
			times.push(performance.now() - t0);
		}
		times.sort((x, y) => x - y);
		const s0 = p.state.syncs;
		inlineInk.commit(path, stroke("one-more", 40, -220, 400, 300));
		p.repaint();
		const perCommit = p.state.syncs - s0;
		const quiet: number[] = [];
		const camera = p.o.camera as { setState(x: number, y: number, z: number): void };
		for (let i = 1; i <= 30; i++) {
			camera.setState(0, 10 * i, 1);
			const t0 = performance.now();
			p.call("followPageGuideInk");
			quiet.push(performance.now() - t0);
		}
		quiet.sort((x, y) => x - y);
		console.log(`RESULT strokes=${inlineInk.strokes(path).length} sync_ms_median=${times[15]!.toFixed(3)} sync_ms_max=${times[29]!.toFixed(3)} follow_nochange_ms_median=${quiet[15]!.toFixed(4)} syncs_per_commit=${perCommit}`);
		expect(perCommit, "one sync for one commit").toBe(1);
	});
});
