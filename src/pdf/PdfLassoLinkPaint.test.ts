import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { InkStroke, computeBBox } from "../ink/Stroke";
import type { PenSample } from "../input/PointerRouter";
import { emptyPage } from "../model/PageData";
import type { PageData, PdfLinkData } from "../model/PageData";
import { themeColours } from "../inline/AttachDecoration";
import { SELECTION_COLOR } from "../inline/InkOverlayLassoSpace";
import { ATTACH_BUTTON_DRAW_PX } from "../inline/LassoTransform";
import { resetTipModeForTest } from "../inline/TipMode";
import { installFakeWindow } from "../../test/routerHarness";
import { PdfInkStore } from "./PdfInkStore";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({
	probeViewer: () => probe.current,
	viewerCanvasOf: () => null,
	wholePageCanvasOf: () => null,
}));

const picker = vi.hoisted(() => ({ calls: [] as unknown[][], answer: null as unknown }));
vi.mock("../commands/LassoLinkPicker", () => ({
	pickLinkTarget: (...args: unknown[]) => {
		picker.calls.push(args);
		return Promise.resolve(picker.answer);
	},
}));

import { PdfInkController } from "./PdfInkController";
import { setViewTurnSource } from "./PdfInkBand";

const ID = "doc-1";
const PDF = "Papers/A.pdf";
const NOTE = "Notes/Target.md";
const NOTE_FILE = { path: NOTE, name: "Target.md", basename: "Target", extension: "md" };
const PAGE_W = 600;
const PAGE_H = 800;
const SIDE = 2;

function inkNear(id: string, cx: number, cy: number): InkStroke {
	const points = [-4, 0, 4].map((d, i) => ({ x: cx + d, y: cy + d, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#000000", width: 2, points, bbox: computeBBox(points, 4), createdAt: 0, page: 1 };
}

const pairOfStrokes = (): InkStroke[] => [inkNear("a", 100, 200), inkNear("b", 130, 215)];

type M = [number, number, number, number, number, number];
const mul = (m: M, a: number, b: number, c: number, d: number, e: number, f: number): M => [
	m[0] * a + m[2] * b,
	m[1] * a + m[3] * b,
	m[0] * c + m[2] * d,
	m[1] * c + m[3] * d,
	m[0] * e + m[2] * f + m[4],
	m[1] * e + m[3] * f + m[5],
];
const apply = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const invert = (m: M): M => {
	const det = m[0] * m[3] - m[1] * m[2];
	return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
};

interface Rect {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

function around(ps: Array<[number, number]>): Rect {
	const xs = ps.map((p) => p[0]);
	const ys = ps.map((p) => p[1]);
	return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

interface Track {
	rects: Rect[];
	points: Array<[number, number]>;
	calls: string[];
	button: unknown;
}

function trackingCtx(canvas: { width: number; height: number }): { ctx: CanvasRenderingContext2D; track: Track } {
	const track: Track = { rects: [], points: [], calls: [], button: null };
	let m: M = [1, 0, 0, 1, 0, 0];
	let page: M = [1, 0, 0, 1, 0, 0];
	const stack: M[] = [];
	const toPage = (x: number, y: number): [number, number] => apply(invert(page), ...apply(m, x, y));
	const log = (name: string, args: unknown[]) =>
		track.calls.push(`${name}(${args.map((a) => (typeof a === "number" ? +a.toFixed(6) : typeof a === "string" || typeof a === "boolean" ? JSON.stringify(a) : typeof a)).join(",")})`);
	const target: Record<string, unknown> = {
		canvas,
		setTransform: (...args: unknown[]) => {
			const t = (typeof args[0] === "object" && args[0] !== null
				? (({ a, b, c, d, e, f }) => [a, b, c, d, e, f])(args[0] as DOMMatrix)
				: args) as M;
			m = [...t] as M;
			if (stack.length === 0) {
				page = m;
				track.points = [];
			}
			log("setTransform", t);
		},
		transform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
			m = mul(m, a, b, c, d, e, f);
			log("transform", [a, b, c, d, e, f]);
		},
		translate: (x: number, y: number) => {
			m = mul(m, 1, 0, 0, 1, x, y);
			log("translate", [x, y]);
		},
		scale: (x: number, y: number) => {
			m = mul(m, x, 0, 0, y, 0, 0);
			log("scale", [x, y]);
		},
		rotate: (r: number) => {
			m = mul(m, Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0);
			log("rotate", [r]);
		},
		save: () => {
			stack.push(m);
			log("save", []);
		},
		restore: () => {
			m = stack.pop() ?? m;
			log("restore", []);
		},
		getTransform: () => ({ a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] }),
		strokeRect: (x: number, y: number, w: number, h: number) => {
			track.rects.push(around([toPage(x, y), toPage(x + w, y), toPage(x, y + h), toPage(x + w, y + h)]));
			log("strokeRect", [x, y, w, h]);
		},
		moveTo: (x: number, y: number) => {
			track.points.push(toPage(x, y));
			log("moveTo", [x, y]);
		},
		lineTo: (x: number, y: number) => {
			track.points.push(toPage(x, y));
			log("lineTo", [x, y]);
		},
		quadraticCurveTo: (cx: number, cy: number, x: number, y: number) => {
			track.points.push(toPage(x, y));
			log("quadraticCurveTo", [cx, cy, x, y]);
		},
		bezierCurveTo: (a: number, b: number, c: number, d: number, x: number, y: number) => {
			track.points.push(toPage(x, y));
			log("bezierCurveTo", [a, b, c, d, x, y]);
		},
		arc: (x: number, y: number, ...rest: unknown[]) => {
			track.points.push(toPage(x, y));
			if (rest[0] === ATTACH_BUTTON_DRAW_PX / 2 - 1) track.button = target.fillStyle;
			log("arc", [x, y, ...rest]);
		},
		clearRect: (...args: unknown[]) => {
			track.button = null;
			log("clearRect", args);
		},
	};
	const ctx = new Proxy(target, {
		get: (t, p) => (p in t ? t[p as string] : (...args: unknown[]) => log(String(p), args)),
		set: (t, p, v) => {
			t[p as string] = v;
			return true;
		},
	});
	return { ctx: ctx as unknown as CanvasRenderingContext2D, track };
}

interface FakeCanvas {
	width: number;
	height: number;
	parentElement: unknown;
	track: Track;
}

const DRAWS = /^(arc|arcTo|ellipse|rect|roundRect|moveTo|lineTo|quadraticCurveTo|bezierCurveTo|fill|stroke|fillRect|strokeRect|fillText|strokeText|drawImage|putImageData)\(/;
const drawsOf = (calls: readonly string[]): string[] => calls.filter((c) => DRAWS.test(c));

function cursorChildren(createCursor: () => any): (options?: { cls?: string }) => any {
	return (options) => {
		const cursor = createCursor();
		if (options?.cls !== "handwriting-pdf-cursor-viewport") return cursor;
		const viewport = {
			parentElement: cursor.parentElement,
			classList: { contains: (cls: string) => cls === "handwriting-pdf-cursor-viewport" },
			setCssStyles() {},
			createDiv: () => cursor,
			remove() {
				cursor.remove();
				viewport.parentElement = null;
			},
		};
		cursor.parentElement = viewport;
		return viewport;
	};
}

type Hit = ReturnType<PdfInkController["pdfLinkChromeAt"]>;
const isButton = (h: Hit): boolean => h === "button";
const isTag = (h: Hit): boolean => typeof h === "string" && h !== "button";

interface Spot {
	x: number;
	y: number;
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

const within = (s: Rect, [x, y]: [number, number], pad = 1): boolean =>
	x >= s.x0 - pad && x <= s.x1 + pad && y >= s.y0 - pad && y <= s.y1 + pad;

interface Band {
	left: number;
	top: number;
	width: number;
	height: number;
}

interface Priv {
	mounted: boolean;
	bindTo(el: unknown): void;
	sync(): void;
	invalidateProbe(): void;
	router: { dispose(): void } | null;
	selected: string[];
	selectionPage: number;
	lassoPts: unknown[];
	dragFrom: unknown;
	pair: { wetCanvas: FakeCanvas; headCanvas: FakeCanvas } | null;
	frameBox(page: number): unknown;
	attachPair(pageEl: unknown, box: unknown): unknown;
	drawLasso(box: unknown): void;
	backingFor(pageEl: unknown, box: unknown): { band: Band } | null;
	historyStep(redo: boolean): boolean;
	penDown(s: PenSample, ev?: PointerEvent): void;
	penRaw(s: PenSample[], ev?: PointerEvent): void;
	penUp(ev?: PointerEvent): void;
}

interface Rig {
	controller: PdfInkController;
	priv: Priv;
	pdfStore: PdfInkStore;
	pageEl: unknown;
	sync(): void;
	frames(): void;
	turn(deg: 0 | 90 | 180 | 270): void;
	select(ids: string[]): void;
	wet(): FakeCanvas;
	inkCanvases(): FakeCanvas[];
	spot(want: (h: Hit) => boolean, area?: Rect): Spot | null;
}

let cleanups: Array<() => void> = [];
const at = (x: number, y: number): PenSample => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
const penEv = (buttons: number) => ({ pointerType: "pen", buttons, button: -1 }) as unknown as PointerEvent;

async function rig(opts: { strokes: InkStroke[]; links?: PdfLinkData[]; pageH?: number; clientH?: number; scrollTop?: number }): Promise<Rig> {
	const pageW = PAGE_W;
	const pageH = opts.pageH ?? PAGE_H;
	let deg: 0 | 90 | 180 | 270 = 0;
	const box = () => (deg % 180 === 0 ? { w: pageW, h: pageH } : { w: pageH, h: pageW });
	const canvases: FakeCanvas[] = [];
	const layer = { getAttribute: (n: string) => (n === "data-main-rotation" ? String(deg) : null) };
	const pageEl: Record<string, unknown> = {
		get clientWidth() {
			return box().w;
		},
		get clientHeight() {
			return box().h;
		},
		createEl: () => {
			const c: Record<string, unknown> & FakeCanvas = {
				width: 300,
				height: 150,
				parentElement: pageEl,
				track: { rects: [], points: [], calls: [], button: null },
				setAttribute: () => {},
				remove() {
					c.parentElement = null;
				},
				setCssStyles: () => {},
				setCssProps: () => {},
				toggleClass: () => {},
				classList: { add: () => {}, remove: () => {} },
				addEventListener: () => {},
			};
			const t = trackingCtx(c);
			c.track = t.track;
			c.getContext = () => t.ctx;
			canvases.push(c);
			return c;
		},
		appendChild: () => {},
		insertBefore: () => {},
		setCssStyles: () => {},
		querySelectorAll: () => [],
		querySelector: (sel: string) => (/main-rotation|textLayer|annotationLayer/.test(sel) ? layer : null),
		getAttribute: () => null,
	};
	const scroller: Record<string, unknown> = {
		scrollTop: opts.scrollTop ?? 0,
		scrollLeft: 0,
		clientWidth: 1600,
		clientHeight: opts.clientH ?? 1200,
		get scrollWidth() {
			return box().w;
		},
		get scrollHeight() {
			return box().h;
		},
		style: { touchAction: "" },
		contains: () => false,
		setPointerCapture: () => {},
		releasePointerCapture: () => {},
		classList: { add: () => {}, remove: () => {}, contains: () => false },
		querySelector: (sel: string) => (/data-page-number="1"/.test(sel) ? pageEl : null),
		addEventListener: () => {},
		removeEventListener: () => {},
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 1600, height: 1200 }),
		setCssStyles: () => {},
	};
	scroller.createDiv = cursorChildren(() => ({
		setAttribute: () => {},
		remove: () => {},
		classList: { add: () => {}, remove: () => {}, toggle: () => {} },
		setCssStyles: () => {},
		parentElement: scroller,
	}));
	const setProbe = () => {
		probe.current = {
			scroller,
			scaleFactor: 1,
			scaleSource: "test",
			pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: box().w, heightPx: box().h, hasCanvas: true }],
		};
	};
	setProbe();
	const queued = new Map<number, FrameRequestCallback>();
	let nextFrame = 1;
	const win = {
		devicePixelRatio: 1,
		navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
		setTimeout: () => 0,
		clearTimeout: () => {},
		requestAnimationFrame: (cb: FrameRequestCallback) => {
			const id = nextFrame++;
			queued.set(id, cb);
			return id;
		},
		cancelAnimationFrame: (id: number) => void queued.delete(id),
		getComputedStyle: () => ({ position: "relative", getPropertyValue: () => "" }),
	};
	const root = { isConnected: true, ownerDocument: { defaultView: win } } as unknown as HTMLElement;
	const files = new Map<string, unknown>([
		[PDF, { path: PDF, name: "A.pdf", basename: "A", extension: "pdf" }],
		[NOTE, NOTE_FILE],
	]);
	const leaf = { view: { file: files.get(PDF), containerEl: root } };

	const page: PageData = { ...emptyPage(ID), strokes: opts.strokes, pdfLinks: opts.links ?? [] };
	const pdfStore = new PdfInkStore();
	pdfStore.attachHost({
		load: async () => ({ data: page }) as never,
		schedule: () => {},
		notice: () => {},
	});
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown> & {
		syncPdfControllers(): void;
		pdfInk: Map<unknown, PdfInkController>;
	};
	Object.assign(plugin, {
		app: {
			workspace: {
				getLeavesOfType: (type: string) => (type === "pdf" ? [leaf] : []),
				openLinkText: vi.fn(),
				onLayoutReady: () => {},
			},
			vault: {
				getFileByPath: (p: string) => files.get(p) ?? null,
				getAbstractFileByPath: (p: string) => files.get(p) ?? null,
			},
			metadataCache: { getFirstLinkpathDest: (p: string) => files.get(p) ?? null },
		},
		settings: { inkPdfColorMode: "darken", linkRenames: [] },
		pdfStore,
		pdfInk: new Map(),
		pdfIds: new Map([[root, ID]]),
		pdfFiles: new Map(),
		pdfCalibration: false,
		resolvePdfId: () => Promise.resolve(),
	});
	await pdfStore.ensureLoaded(ID);
	expect(pdfStore.inkReady(ID), "premise: the ink file was read").toBe(true);
	plugin.syncPdfControllers();
	const controller = plugin.pdfInk.get(root);
	if (!controller) throw new Error("the plugin built no controller for the pdf leaf");
	setViewTurnSource(controller, () => deg);
	const priv = controller as unknown as Priv;
	cleanups.push(() => priv.router?.dispose());
	priv.mounted = true;
	priv.bindTo(scroller);
	const sync = () => {
		priv.invalidateProbe();
		setProbe();
		priv.sync();
	};
	const wet = (): FakeCanvas => {
		const c = priv.pair?.wetCanvas;
		if (!c) throw new Error("no wet layer on the page");
		return c;
	};
	return {
		controller,
		priv,
		pdfStore,
		pageEl,
		sync,
		frames: () => {
			for (let round = 0; round < 5 && queued.size > 0; round++) {
				const due = [...queued.values()];
				queued.clear();
				for (const cb of due) cb(0);
			}
		},
		turn: (d) => {
			deg = d;
			sync();
		},
		select: (ids) => {
			priv.selected = ids;
			priv.selectionPage = 1;
			const b = priv.frameBox(1);
			priv.attachPair(pageEl, b);
			priv.drawLasso(b);
		},
		wet,
		inkCanvases: () =>
			canvases.filter((c) => c !== priv.pair?.wetCanvas && c !== priv.pair?.headCanvas && c.parentElement !== null),
		spot: (want, area = { x0: 0, y0: 0, x1: box().w, y1: box().h }) => {
			let x0 = Infinity;
			let y0 = Infinity;
			let x1 = -Infinity;
			let y1 = -Infinity;
			let first: { x: number; y: number } | null = null;
			for (let y = area.y0; y <= area.y1; y += 2) {
				for (let x = area.x0; x <= area.x1; x += 2) {
					if (!want(controller.pdfLinkChromeAt(1, { x, y }))) continue;
					first ??= { x, y };
					x0 = Math.min(x0, x);
					y0 = Math.min(y0, y);
					x1 = Math.max(x1, x);
					y1 = Math.max(y1, y);
				}
			}
			if (!first) return null;
			const mid = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
			const p = want(controller.pdfLinkChromeAt(1, mid)) ? mid : first;
			return { x: p.x, y: p.y, x0, y0, x1, y1 };
		},
	};
}

function markCalls(cs: readonly FakeCanvas[]): Map<FakeCanvas, number> {
	return new Map(cs.map((c) => [c, c.track.calls.length]));
}

function inkCallsSince(r: Rig, mark: Map<FakeCanvas, number>): string[] {
	return r.inkCanvases().flatMap((c) => c.track.calls.slice(mark.get(c) ?? 0));
}

function pointsSince(c: FakeCanvas, from: { list: Array<[number, number]>; n: number }): Array<[number, number]> {
	return c.track.points === from.list ? c.track.points.slice(from.n) : c.track.points;
}
const pointsMark = (c: FakeCanvas) => ({ list: c.track.points, n: c.track.points.length });

function turned(deg: 0 | 90 | 180 | 270, x: number, y: number): [number, number] {
	switch (deg) {
		case 0:
			return [x, y];
		case 90:
			return [PAGE_H - y, x];
		case 180:
			return [PAGE_W - x, PAGE_H - y];
		case 270:
			return [y, PAGE_W - x];
	}
}

const spotOn = (deg: 0 | 90 | 180 | 270, s: Rect): Rect => around([turned(deg, s.x0, s.y0), turned(deg, s.x1, s.y1)]);

async function linkHeld(r: Rig): Promise<void> {
	picker.answer = NOTE_FILE;
	const linking = r.controller.linkSelected();
	expect(linking, "premise: linking is offered for the held selection").not.toBeNull();
	await expect(linking, "premise: the selection was linked").resolves.toBe("linked");
}

async function snipCalls(r: Rig): Promise<string[]> {
	const made: FakeCanvas[] = [];
	g.createEl = (): unknown => {
		const c: Record<string, unknown> & FakeCanvas = {
			width: 0,
			height: 0,
			parentElement: null,
			track: { rects: [], points: [], calls: [], button: null },
			toBlob: (cb: (b: Blob | null) => void) => cb(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" })),
		};
		const t = trackingCtx(c);
		c.track = t.track;
		c.getContext = () => t.ctx;
		made.push(c);
		return c;
	};
	try {
		const result = await r.controller.snipSelection();
		expect(result.ok, result.ok ? "" : `snip refused: ${result.reason}`).toBe(true);
	} finally {
		delete g.createEl;
	}
	const c = made[0];
	if (!c) throw new Error("the snip made no canvas");
	return c.track.calls;
}

let uninstallWindow: () => void = () => {};
beforeAll(() => {
	uninstallWindow = installFakeWindow();
});
afterAll(() => {
	uninstallWindow();
});

beforeEach(() => {
	cleanups = [];
	picker.calls.length = 0;
	picker.answer = NOTE_FILE;
	resetTipModeForTest();
	vi.spyOn(PdfInkController.prototype, "mount").mockImplementation(() => {});
});
afterEach(() => {
	for (const c of cleanups.reverse()) c();
	probe.current = null;
	vi.restoreAllMocks();
	resetTipModeForTest();
	delete g.createEl;
});

describe("lasso link on a PDF: the button and the tag on the page", () => {
	it("L2: with strokes selected the button is drawn on the wet layer, where the hit test finds it", async () => {
		const r = await rig({ strokes: pairOfStrokes() });
		r.sync();
		r.select(["a", "b"]);
		const btn = r.spot(isButton);
		expect(btn, "the held selection shows no link button").not.toBeNull();
		const drawn = r.wet().track.points.filter((p) => within(btn!, p));
		expect(drawn.length, "the hit test answers where the wet layer drew no button").toBeGreaterThan(0);
	});

	it("L2: while a loop is being drawn the button is not shown", async () => {
		const r = await rig({ strokes: pairOfStrokes() });
		r.sync();
		r.select(["a", "b"]);
		const btn = r.spot(isButton);
		expect(btn, "premise: the held selection shows its link button").not.toBeNull();
		r.priv.penDown(at(400, 500), penEv(SIDE));
		const from = pointsMark(r.wet());
		for (const [x, y] of [
			[480, 500],
			[480, 600],
			[400, 600],
		] as const) {
			r.priv.penRaw([at(x, y)], penEv(SIDE));
		}
		r.frames();
		expect(r.priv.lassoPts.length, "premise: a loop is being drawn").toBeGreaterThan(2);
		expect(r.spot(isButton), "the button is shown during a loop").toBeNull();
		expect(pointsSince(r.wet(), from).filter((p) => within(btn!, p)), "the wet layer drew the button during a loop").toEqual([]);
		r.priv.penUp(penEv(SIDE));
	});

	it("L2: while the selection is dragged the button is not shown", async () => {
		const r = await rig({ strokes: pairOfStrokes() });
		r.sync();
		r.select(["a", "b"]);
		const btn = r.spot(isButton);
		expect(btn, "premise: the held selection shows its link button").not.toBeNull();
		r.priv.penDown(at(100, 200), penEv(SIDE));
		expect(r.priv.dragFrom, "premise: the press grabbed the selection").not.toBeNull();
		const from = pointsMark(r.wet());
		r.priv.penRaw([at(110, 200)], penEv(SIDE));
		r.priv.penRaw([at(120, 200)], penEv(SIDE));
		r.frames();
		expect(r.spot(isButton), "the button is shown during a drag").toBeNull();
		const moved = { x0: btn!.x0 + 20, y0: btn!.y0, x1: btn!.x1 + 20, y1: btn!.y1 };
		const chrome = pointsSince(r.wet(), from).filter((p) => within(btn!, p) || within(moved, p));
		expect(chrome, "the wet layer drew the button during a drag").toEqual([]);
		r.priv.penUp(penEv(SIDE));
	});

	it("L2: while the ink is not ready the button is hidden", async () => {
		const r = await rig({ strokes: pairOfStrokes() });
		r.sync();
		r.select(["a", "b"]);
		expect(r.spot(isButton), "premise: the held selection shows its link button").not.toBeNull();
		const wet = r.wet();
		const n = wet.track.calls.length;
		vi.spyOn(r.pdfStore, "inkReady").mockReturnValue(false);
		r.controller.refresh();
		r.frames();
		r.sync();
		expect(r.spot(isButton), "the button is shown while the ink is not ready").toBeNull();
		expect(
			wet.track.calls.slice(n).some((c) => c.startsWith("clearRect(")),
			"the button's pixels were left on the wet layer while the ink is not ready"
		).toBe(true);
	});

	it("L4/N1: a selection at the page's foot, with the band smaller than the page, keeps the whole button inside the page and the band, and the hit test answers only there", async () => {
		const FOOT_H = 1600;
		const strokes = [inkNear("a", 300, 1585), inkNear("b", 330, 1588)];
		const r = await rig({ strokes, pageH: FOOT_H, clientH: 600, scrollTop: 1000 });
		r.sync();
		r.select(["a", "b"]);
		const band = r.priv.backingFor(r.pageEl, r.priv.frameBox(1))?.band;
		expect(band, "premise: the page has a band").toBeDefined();
		expect(band!.height, "premise: at this zoom the band is smaller than the page").toBeLessThan(FOOT_H);
		const sel = around(strokes.flatMap((s) => [[s.bbox.x, s.bbox.y], [s.bbox.x + s.bbox.width, s.bbox.y + s.bbox.height]] as Array<[number, number]>));
		const area = { x0: sel.x0 - 150, y0: sel.y0 - 150, x1: sel.x1 + 150, y1: FOOT_H + 60 };
		const btn = r.spot(isButton, area);
		expect(btn, "a selection at the page's foot shows no link button").not.toBeNull();
		const show = (s: Rect) => `[${s.x0}, ${s.y0} .. ${s.x1}, ${s.y1}]`;
		expect(
			btn!.x0 >= 0 && btn!.y0 >= 0 && btn!.x1 <= PAGE_W && btn!.y1 <= FOOT_H,
			`the button answers off the page: ${show(btn!)}`
		).toBe(true);
		expect(
			btn!.x0 >= band!.left && btn!.y0 >= band!.top && btn!.x1 <= band!.left + band!.width && btn!.y1 <= band!.top + band!.height,
			`the button answers outside the band: ${show(btn!)}, band ${band!.left}, ${band!.top} ${band!.width}x${band!.height}`
		).toBe(true);
	});

	it("B10: a link puts the tag on the page by the next frame, and its undo takes it off by the next frame", async () => {
		const r = await rig({ strokes: pairOfStrokes() });
		let mark = markCalls(r.inkCanvases());
		r.sync();
		const unlinked = drawsOf(inkCallsSince(r, mark));
		expect(unlinked.length, "premise: the first paint drew the ink").toBeGreaterThan(0);
		r.select(["a", "b"]);
		expect(r.spot(isTag), "premise: no tag before the link").toBeNull();

		mark = markCalls(r.inkCanvases());
		await linkHeld(r);
		r.frames();
		r.sync();
		const linked = drawsOf(inkCallsSince(r, mark));
		expect(linked.length, "the page was not painted again with its tag by the next frame after the link").toBeGreaterThan(unlinked.length);
		expect(r.spot(isTag), "the link shows no tag").not.toBeNull();

		mark = markCalls(r.inkCanvases());
		expect(r.priv.historyStep(false), "premise: the link is one undo step").toBe(true);
		r.frames();
		r.sync();
		const undone = drawsOf(inkCallsSince(r, mark));
		expect(undone, "the page was not painted again without its tag by the next frame after the undo").toEqual(unlinked);
		expect(r.spot(isTag), "the undone link still shows a tag").toBeNull();
	});

	it("the button is blue while all the held ink is in one link and grey otherwise, and follows the links with no new lasso", async () => {
		const r = await rig({ strokes: [...pairOfStrokes(), inkNear("c", 160, 205)] });
		const names = new Map<unknown, string>([[SELECTION_COLOR, "blue"], [themeColours(null).muted, "grey"], [null, "no button"]]);
		const seen: string[] = [];
		const look = (when: string) => {
			r.frames();
			r.sync();
			const fill = r.wet().track.button;
			seen.push(`${when}: ${names.get(fill) ?? String(fill)}`);
		};
		r.sync();
		r.select(["a", "b"]);
		look("not linked");
		await linkHeld(r);
		look("linked, same lasso");
		expect(r.priv.historyStep(false), "premise: the link is one undo step").toBe(true);
		look("undo lets the lasso go");
		r.select(["a", "b"]);
		look("undone, lassoed again");
		expect(r.priv.historyStep(true), "premise: the link comes back with redo").toBe(true);
		r.select(["a", "b"]);
		look("redone, lassoed again");
		const links = r.pdfStore.links(ID);
		expect(r.pdfStore.setLinks(ID, []), "premise: the link goes").toBe(true);
		r.controller.refresh();
		look("link gone elsewhere, same lasso");
		expect(r.pdfStore.setLinks(ID, links), "premise: the link comes back").toBe(true);
		r.controller.refresh();
		look("link back from elsewhere, same lasso");
		r.select(["a"]);
		look("one stroke of the link");
		r.select(["a", "c"]);
		look("half linked");
		r.select(["c"]);
		await linkHeld(r);
		look("the other stroke linked on its own");
		r.select(["a", "c"]);
		look("two links");
		expect(seen).toEqual([
			"not linked: grey",
			"linked, same lasso: blue",
			"undo lets the lasso go: no button",
			"undone, lassoed again: grey",
			"redone, lassoed again: blue",
			"link gone elsewhere, same lasso: grey",
			"link back from elsewhere, same lasso: blue",
			"one stroke of the link: blue",
			"half linked: grey",
			"the other stroke linked on its own: blue",
			"two links: grey",
		]);
	});

	it("B11: on a turned page no button is shown, and the tag turns with the page", async () => {
		const link: PdfLinkData = { id: "link-1", page: 1, strokeIds: ["a", "b"], target: { path: NOTE } };
		const r = await rig({ strokes: pairOfStrokes(), links: [link] });
		r.sync();
		r.select(["a", "b"]);
		const btn = r.spot(isButton);
		expect(btn, "premise: upright, the held selection shows its link button").not.toBeNull();
		const tag = r.spot(isTag);
		expect(tag, "premise: upright, the link shows its tag").not.toBeNull();
		const from = pointsMark(r.wet());
		r.turn(90);
		expect(r.spot(isButton), "the button is shown on a turned page").toBeNull();
		const chrome = pointsSince(r.wet(), from).filter((p) => within(btn!, p) || within(spotOn(90, btn!), p));
		expect(chrome, "the wet layer drew the button on a turned page").toEqual([]);
		const turnedTag = r.spot(isTag);
		expect(turnedTag, "the tag is gone on a turned page").not.toBeNull();
		const [tx, ty] = turned(90, tag!.x, tag!.y);
		expect(
			Math.hypot(turnedTag!.x - tx, turnedTag!.y - ty),
			`the tag did not turn with the page: at ${turnedTag!.x}, ${turnedTag!.y}, turned spot ${tx}, ${ty}`
		).toBeLessThanOrEqual(3);
		const painted = r.inkCanvases().flatMap((c) => c.track.points).filter((p) => within(spotOn(90, tag!), p));
		expect(painted.length, "the ink canvas painted nothing where the turned tag answers").toBeGreaterThan(0);
	});

	it("N2: snipping linked ink gives no tag pixels", async () => {
		const r = await rig({ strokes: pairOfStrokes() });
		r.sync();
		r.select(["a", "b"]);
		const unlinked = await snipCalls(r);
		expect(drawsOf(unlinked).length, "premise: the snip drew the ink").toBeGreaterThan(0);
		await linkHeld(r);
		r.frames();
		r.sync();
		expect(r.spot(isTag), "premise: the link shows its tag on the page").not.toBeNull();
		r.select(["a", "b"]);
		const linked = await snipCalls(r);
		expect(linked, "the snip of linked ink drew more than the same snip unlinked").toEqual(unlinked);
	});

	it("B11: a link beside ink at the top left stays on the page", async () => {
		const link: PdfLinkData = { id: "edge", page: 1, strokeIds: ["a"], target: { path: NOTE } };
		const r = await rig({ strokes: [inkNear("a", 8, 9)], links: [link] });
		r.sync();
		const tag = r.spot(isTag);
		expect(tag, "a tag beside the page edge was clipped away").not.toBeNull();
		expect(tag!.x1 - tag!.x0).toBeGreaterThanOrEqual(10);
		expect(tag!.y1 - tag!.y0).toBeGreaterThanOrEqual(10);
	});

	it("B5: link placement uses the live list even before the next page repaint", async () => {
		const r = await rig({ strokes: pairOfStrokes() });
		r.sync();
		r.select(["a", "b"]);
		await linkHeld(r);
		expect(r.spot(isTag), "the hit test missed a newly stored link").not.toBeNull();
		expect(r.priv.historyStep(false)).toBe(true);
		expect(r.spot(isTag), "a deleted tag remained clickable").toBeNull();
	});
});
