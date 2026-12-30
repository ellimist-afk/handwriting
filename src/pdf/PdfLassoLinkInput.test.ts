import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Platform } from "obsidian";
import HandwritingPlugin from "../main";
import { InkStroke, computeBBox } from "../ink/Stroke";
import type { PenSample } from "../input/PointerRouter";
import { emptyPage } from "../model/PageData";
import type { PageData, PdfLinkData } from "../model/PageData";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";
import { clearToolPicked, setMouseInk } from "../inline/MouseInk";
import { resetPenInkForTest, setPenInk } from "../inline/PenInk";
import { fakeEl, installFakeWindow, penEvent } from "../../test/routerHarness";
import { PdfInkStore } from "./PdfInkStore";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const shown = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class Notice {
		constructor(message: string) {
			shown.push(message);
		}
	}
	return { ...actual, Notice };
});

const picker = vi.hoisted(() => ({
	calls: [] as unknown[][],
	answer: (): Promise<unknown> => new Promise(() => {}),
}));
vi.mock("../commands/LassoLinkPicker", () => ({
	pickLinkTarget: (...args: unknown[]) => {
		picker.calls.push(args);
		return picker.answer();
	},
}));

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({
	probeViewer: () => probe.current,
	viewerCanvasOf: () => null,
	wholePageCanvasOf: () => null,
}));

import { PdfInkController } from "./PdfInkController";
import { setViewTurnSource } from "./PdfInkBand";

const ID = "doc-1";
const PDF = "Papers/A.pdf";
const NOTE = "Notes/Target.md";
const PAGE_W = 600;
const PAGE_H = 800;
const NOT_READY = "Handwriting: this PDF's ink is not ready - try again in a moment";
const SIDE = 2;
const ERASER = 32;
const LINK: PdfLinkData = { id: "link-1", page: 1, strokeIds: ["a", "b"], target: { path: NOTE } };
const AROUND = [
	[110, 160],
	[230, 160],
	[230, 260],
	[110, 260],
	[110, 160],
] as const;
const AREA = { x0: 0, y0: 0, x1: 400, y1: 500 };

function inkNear(id: string, cx: number, cy: number): InkStroke {
	const points = [-4, 0, 4].map((d, i) => ({ x: cx + d, y: cy + d, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#000000", width: 2, points, bbox: computeBBox(points, 4), createdAt: 0, page: 1 };
}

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

function quietCtx(canvas: unknown): CanvasRenderingContext2D {
	const target: Record<string, unknown> = {
		canvas,
		getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
		measureText: () => ({ width: 0 }),
	};
	return new Proxy(target, {
		get: (t, p) => (p in t ? t[p as string] : () => undefined),
		set: (t, p, v) => {
			t[p as string] = v;
			return true;
		},
	}) as unknown as CanvasRenderingContext2D;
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

interface Priv {
	mounted: boolean;
	bindTo(el: unknown): void;
	sync(): void;
	invalidateProbe(): void;
	router: { dispose(): void; palmsBlocked: number } | null;
	selected: string[];
	lassoPts: unknown[];
	pinchBridge: unknown;
	openingCarries: () => boolean;
	penDown(s: PenSample, ev?: PointerEvent): void;
	penRaw(s: PenSample[], ev?: PointerEvent): void;
	penUp(ev?: PointerEvent): void;
}

type Scroller = ReturnType<typeof fakeEl> & Record<string, unknown>;

interface Rig {
	controller: PdfInkController;
	priv: Priv;
	pdfStore: PdfInkStore;
	scroller: Scroller;
	opened: ReturnType<typeof vi.fn>;
	sync(): void;
	frame(deg: 0 | 90 | 180 | 270, zoom?: number): void;
	turn(deg: 0 | 90 | 180 | 270): void;
	fire(ev: PointerEvent): void;
	click(pointerType: string, x: number, y: number, opts?: { keys?: Record<string, boolean>; optional?: boolean }): { prevented: boolean; stopped: boolean };
	lasso(): void;
	strokes(): readonly InkStroke[];
	spot(want: (h: Hit) => boolean): Spot | null;
	letGo(): void;
}

let cleanups: Array<() => void> = [];
let now = 1000;
const next = (dt = 20): number => (now += dt);
const at = (x: number, y: number): PenSample => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
const penEv = (buttons: number) => ({ pointerType: "pen", buttons, button: -1 }) as unknown as PointerEvent;

async function rig(opts: { link?: boolean } = {}): Promise<Rig> {
	let deg: 0 | 90 | 180 | 270 = 0;
	let zoom = 1;
	const box = () => (deg % 180 === 0 ? { w: PAGE_W * zoom, h: PAGE_H * zoom } : { w: PAGE_H * zoom, h: PAGE_W * zoom });
	const layer = { getAttribute: (n: string) => (n === "data-main-rotation" ? String(deg) : null) };
	const pageEl: Record<string, unknown> = {
		get clientWidth() {
			return box().w;
		},
		get clientHeight() {
			return box().h;
		},
		createEl: () => {
			const c: Record<string, unknown> = {
				width: 300,
				height: 150,
				parentElement: pageEl,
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
			const ctx = quietCtx(c);
			c.getContext = () => ctx;
			return c;
		},
		appendChild: () => {},
		insertBefore: () => {},
		setCssStyles: () => {},
		querySelectorAll: () => [],
		querySelector: (sel: string) => (/main-rotation|textLayer|annotationLayer/.test(sel) ? layer : null),
		getAttribute: () => null,
	};
	const scroller = fakeEl() as Scroller;
	Object.assign(scroller, {
		clientWidth: 800,
		clientHeight: 600,
		scrollWidth: 800,
		scrollHeight: 1600,
		querySelector: (sel: string) => (/data-page-number="1"/.test(sel) ? pageEl : null),
		querySelectorAll: () => [],
	});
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
	const win = {
		devicePixelRatio: 1,
		navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
		setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
		clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
		requestAnimationFrame: () => 0,
		cancelAnimationFrame: () => {},
		getComputedStyle: () => ({ position: "relative", getPropertyValue: () => "" }),
	};
	const root = { isConnected: true, ownerDocument: { defaultView: win } } as unknown as HTMLElement;
	const files = new Map([
		[PDF, { path: PDF, name: "A.pdf", basename: "A", extension: "pdf" }],
		[NOTE, { path: NOTE, name: "Target.md", basename: "Target", extension: "md" }],
		["Third.md", { path: "Third.md", name: "Third.md", basename: "Third", extension: "md" }],
		["Replaced.md", { path: "Replaced.md", name: "Replaced.md", basename: "Replaced", extension: "md" }],
	]);
	const leaf = { view: { file: files.get(PDF), containerEl: root } };

	const page: PageData = {
		...emptyPage(ID),
		strokes: [inkNear("a", 150, 200), inkNear("b", 180, 215)],
		pdfLinks: opts.link ? [LINK] : [],
	};
	const pdfStore = new PdfInkStore();
	pdfStore.attachHost({
		load: async () => ({ data: page }) as never,
		schedule: () => {},
		notice: () => {},
	});
	const opened = vi.fn();
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown> & {
		syncPdfControllers(): void;
		pdfInk: Map<unknown, PdfInkController>;
	};
	Object.assign(plugin, {
		app: {
			workspace: {
				getLeavesOfType: (type: string) => (type === "pdf" ? [leaf] : []),
				openLinkText: opened,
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
	sync();

	const fire = (ev: PointerEvent): void => {
		const h = scroller.handlers.get(ev.type);
		if (!h && ev.type === "pointerrawupdate") return;
		if (!h) throw new Error(`the router registered no handler for ${ev.type}`);
		h(ev as unknown as Event);
	};
	const click: Rig["click"] = (pointerType, x, y, o = {}) => {
		const state = { prevented: false, stopped: false };
		const ev = {
			type: "click",
			pointerType,
			pointerId: pointerType === "touch" ? 31 : 1,
			isPrimary: true,
			clientX: x,
			clientY: y,
			button: 0,
			buttons: 0,
			detail: 1,
			timeStamp: next(),
			ctrlKey: false,
			metaKey: false,
			shiftKey: false,
			altKey: false,
			target: scroller,
			...o.keys,
			preventDefault: () => {
				state.prevented = true;
			},
			stopPropagation: () => {
				state.stopped = true;
			},
			stopImmediatePropagation: () => {
				state.stopped = true;
			},
			get defaultPrevented() {
				return state.prevented;
			},
		};
		const h = scroller.handlers.get("click");
		if (!h) {
			if (o.optional) return state;
			throw new Error("no click listener on the scroller");
		}
		h(ev as unknown as Event);
		return state;
	};
	const spot = (want: (h: Hit) => boolean): Spot | null => {
		let x0 = Infinity;
		let y0 = Infinity;
		let x1 = -Infinity;
		let y1 = -Infinity;
		let first: { x: number; y: number } | null = null;
		for (let y = AREA.y0; y <= AREA.y1; y += 2) {
			for (let x = AREA.x0; x <= AREA.x1; x += 2) {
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
	};
	return {
		controller,
		priv,
		pdfStore,
		scroller,
		opened,
		sync,
		frame: (d, scale = 1) => {
			deg = d;
			zoom = scale;
			priv.invalidateProbe();
			setProbe();
		},
		turn: (d) => {
			deg = d;
			sync();
		},
		fire,
		click,
		lasso: () => {
			priv.penDown(at(AROUND[0][0], AROUND[0][1]), penEv(SIDE));
			for (const [x, y] of AROUND.slice(1)) priv.penRaw([at(x, y)], penEv(SIDE));
			priv.penUp(penEv(SIDE));
			sync();
		},
		strokes: () => pdfStore.strokes(ID),
		spot,
		letGo: () => {
			plugin.pdfInk.delete(root);
		},
	};
}

function pointer(
	r: Rig,
	type: "pointerdown" | "pointermove" | "pointerup",
	pointerType: "pen" | "mouse" | "touch",
	x: number,
	y: number,
	o: { buttons?: number; pointerId?: number; isPrimary?: boolean; keys?: Record<string, boolean> } = {}
): void {
	const up = type === "pointerup";
	const buttons = o.buttons ?? (up ? 0 : 1);
	const ev = penEvent(type, next(), {
		pointerType,
		x,
		y,
		pointerId: o.pointerId ?? (pointerType === "pen" ? 7 : pointerType === "mouse" ? 1 : 31),
		isPrimary: o.isPrimary ?? true,
		buttons,
		pressure: up || buttons === 0 || pointerType === "touch" ? 0 : 0.5,
	});
	r.fire(Object.assign(ev, o.keys ?? {}));
}

function tap(r: Rig, x: number, y: number): void {
	pointer(r, "pointerdown", "touch", x, y);
	pointer(r, "pointerup", "touch", x, y);
}

function fingerDrag(r: Rig, x: number, y: number): void {
	pointer(r, "pointerdown", "touch", x, y);
	for (let i = 1; i <= 4; i++) pointer(r, "pointermove", "touch", x, y - 10 * i);
	pointer(r, "pointerup", "touch", x, y - 40);
}

function selectAndFindButton(r: Rig): Spot {
	r.lasso();
	expect([...r.priv.selected].sort(), "premise: the lasso selected both strokes").toEqual(["a", "b"]);
	const btn = r.spot(isButton);
	expect(btn, "premise: the held selection shows its link button").not.toBeNull();
	return btn!;
}

function findTag(r: Rig): Spot {
	const tag = r.spot(isTag);
	expect(tag, "premise: the served link shows its tag").not.toBeNull();
	expect(r.controller.pdfLinkChromeAt(1, tag!), "premise: the tag answers with its link's id").toBe(LINK.id);
	return tag!;
}

const inkOf = (r: Rig): string => JSON.stringify(r.strokes());

let uninstallWindow: () => void = () => {};
beforeAll(() => {
	uninstallWindow = installFakeWindow();
});
afterAll(() => {
	uninstallWindow();
});

const macOS = Platform.isMacOS;
beforeEach(() => {
	cleanups = [];
	now = 1000;
	shown.length = 0;
	picker.calls.length = 0;
	picker.answer = () => new Promise(() => {});
	resetTipModeForTest();
	clearToolPicked();
	setMouseInk(false);
	resetPenInkForTest();
	vi.spyOn(PdfInkController.prototype, "mount").mockImplementation(() => {});
});
afterEach(() => {
	for (const c of cleanups.reverse()) c();
	probe.current = null;
	vi.restoreAllMocks();
	setMouseInk(false);
	resetPenInkForTest();
	resetTipModeForTest();
	clearToolPicked();
	Platform.isMacOS = macOS;
});

describe("lasso link on a PDF: the button and the tag under each pointer", () => {
	it("H3: the painted button refuses a pen press while a real reload has no strokes", async () => {
		const r = await rig(), btn = selectAndFindButton(r), before = inkOf(r);
		const page = { ...emptyPage(ID), strokes: [...r.strokes()] };
		let release!: () => void;
		const read = new Promise<void>(resolve => { release = resolve; });
		const schedule = vi.fn();
		r.pdfStore.attachHost({ load: async () => { await read; return { data: page } as never; }, schedule, notice: () => {} });
		const reload = r.pdfStore.reloadExternal(ID);
		expect(r.pdfStore.inkReady(ID)).toBe(false);
		expect(r.strokes()).toEqual([]);
		shown.length = 0;
		pointer(r, "pointerdown", "pen", btn.x, btn.y);
		pointer(r, "pointermove", "pen", btn.x + 1, btn.y);
		pointer(r, "pointerup", "pen", btn.x + 1, btn.y);
		release();
		await reload;
		expect(shown).toContain(NOT_READY);
		expect(inkOf(r)).toBe(before);
		expect(schedule).not.toHaveBeenCalled();
		expect(picker.calls).toHaveLength(0);
		expect(r.opened).not.toHaveBeenCalled();
		expect([...r.priv.selected].sort()).toEqual(["a", "b"]);
	});

	it.each([false, true])("M1: press past the old page edge with refit %s", async refit => {
		const r = await rig();
		r.pdfStore.replaceAll(ID, [inkNear("a", 435, 200), inkNear("b", 465, 215)]);
		const loop = AROUND.map(([x, y]) => at(x + 285, y));
		r.priv.penDown(loop[0]!, penEv(SIDE));
		for (const sample of loop.slice(1)) r.priv.penRaw([sample], penEv(SIDE));
		r.priv.penUp(penEv(SIDE));
		r.sync();
		expect(r.controller.pdfLinkChromeAt(1, { x: 450, y: 249 })).toBe("button");
		const before = inkOf(r);
		r.frame(0, 1.5);
		if (refit) r.sync();
		const x = 675, y = 223 * 1.5 + 26;
		pointer(r, "pointerdown", "pen", x, y);
		pointer(r, "pointerup", "pen", x, y);
		expect(picker.calls).toHaveLength(1);
		expect(inkOf(r)).toBe(before);
	});

	it("B7/L3: a bare tip pressed and lifted on the button keeps the selection, draws no stroke and no loop, and opens the picker on the lift", async () => {
		const r = await rig();
		const btn = selectAndFindButton(r);
		const before = inkOf(r);
		const sel = [...r.priv.selected];
		pointer(r, "pointerdown", "pen", btn.x, btn.y);
		expect(r.priv.lassoPts.length, "the press on the button started a loop").toBe(0);
		expect(picker.calls.length, "the picker opened at the press, not the lift").toBe(0);
		pointer(r, "pointermove", "pen", btn.x + 1, btn.y);
		expect(r.priv.lassoPts.length, "a move on the button drew a loop").toBe(0);
		pointer(r, "pointerup", "pen", btn.x + 1, btn.y);
		expect(picker.calls.length, "the lift on the button did not open the picker").toBe(1);
		expect(picker.calls[0]?.[1], "the picker was not asked for this PDF").toBe(PDF);
		expect(inkOf(r), "the press on the button drew or moved ink").toBe(before);
		expect(r.priv.selected, "the press on the button let go of the selection").toEqual(sel);
		expect(r.opened, "the button opened a note").not.toHaveBeenCalled();
	});

	it("B7/L3: with the lasso tool on, a tip pressed and lifted on the button keeps the selection, draws no loop and opens the picker", async () => {
		const r = await rig();
		const btn = selectAndFindButton(r);
		setTipMode("lasso");
		const before = inkOf(r);
		const sel = [...r.priv.selected];
		pointer(r, "pointerdown", "pen", btn.x, btn.y);
		pointer(r, "pointermove", "pen", btn.x + 1, btn.y);
		expect(r.priv.lassoPts.length, "the lasso tool on the button started a loop").toBe(0);
		pointer(r, "pointerup", "pen", btn.x + 1, btn.y);
		expect(picker.calls.length, "the lift on the button did not open the picker").toBe(1);
		expect(r.priv.selected, "the lasso tool on the button let go of the selection").toEqual(sel);
		expect(inkOf(r), "the lasso tool on the button moved ink").toBe(before);
	});

	it("B7/L3: a tip pressed on the button, moved 30 px and lifted opens nothing, draws nothing and keeps the selection", async () => {
		const r = await rig();
		const btn = selectAndFindButton(r);
		const before = inkOf(r);
		const sel = [...r.priv.selected];
		pointer(r, "pointerdown", "pen", btn.x, btn.y);
		for (const d of [10, 20, 30]) pointer(r, "pointermove", "pen", btn.x + d, btn.y);
		expect(r.priv.lassoPts.length, "the press moved off the button drew a loop").toBe(0);
		pointer(r, "pointerup", "pen", btn.x + 30, btn.y);
		expect(picker.calls.length, "a lift 30 px off the button opened the picker").toBe(0);
		expect(r.opened, "a lift 30 px off the button opened a note").not.toHaveBeenCalled();
		expect(inkOf(r), "the press moved off the button drew a stroke or dragged the selection").toBe(before);
		expect(r.priv.selected, "the press moved off the button let go of the selection").toEqual(sel);
	});

	it("B7/L3: a pen landing on the button while a pinch is live cancels the pinch", async () => {
		const r = await rig();
		const btn = selectAndFindButton(r);
		const bridge = r.priv.pinchBridge as { ids: [number, number] | null };
		bridge.ids = [41, 42];
		pointer(r, "pointerdown", "pen", btn.x, btn.y);
		expect(bridge.ids, "the pinch the pen landed in is still live").toBeNull();
		pointer(r, "pointerup", "pen", btn.x, btn.y);
	});

	it("B7/L3: a bare tip on the button while the ink's read is out is refused with the notice, draws nothing and opens nothing", async () => {
		const r = await rig();
		const btn = selectAndFindButton(r);
		const before = inkOf(r);
		vi.spyOn(r.pdfStore, "inkReady").mockReturnValue(false);
		shown.length = 0;
		pointer(r, "pointerdown", "pen", btn.x, btn.y);
		pointer(r, "pointermove", "pen", btn.x + 1, btn.y);
		pointer(r, "pointerup", "pen", btn.x + 1, btn.y);
		expect(shown, "the refused press said nothing").toContain(NOT_READY);
		expect(inkOf(r), "the press while not ready drew ink").toBe(before);
		expect(picker.calls.length, "the press while not ready opened the picker").toBe(0);
		expect(r.opened, "the press while not ready opened a note").not.toHaveBeenCalled();
	});

	it("B7/L3: a bare tip on the button while an opening carries is refused with the notice, draws nothing and opens nothing", async () => {
		const r = await rig();
		const btn = selectAndFindButton(r);
		const before = inkOf(r);
		r.priv.openingCarries = () => true;
		shown.length = 0;
		pointer(r, "pointerdown", "pen", btn.x, btn.y);
		pointer(r, "pointermove", "pen", btn.x + 1, btn.y);
		pointer(r, "pointerup", "pen", btn.x + 1, btn.y);
		expect(shown, "the refused press said nothing").toContain(NOT_READY);
		expect(inkOf(r), "the press while carrying drew ink").toBe(before);
		expect(picker.calls.length, "the press while carrying opened the picker").toBe(0);
		expect(r.opened, "the press while carrying opened a note").not.toHaveBeenCalled();
	});

	it("L6/B6: a finger tap on the button opens the picker", async () => {
		const r = await rig();
		const btn = selectAndFindButton(r);
		const before = inkOf(r);
		tap(r, btn.x, btn.y);
		expect(picker.calls.length, "the finger tap on the button did not open the picker").toBe(1);
		expect(r.opened, "the finger tap on the button opened a note").not.toHaveBeenCalled();
		expect(inkOf(r), "the finger tap on the button drew ink").toBe(before);
	});

	it("L6/B6: a finger tap on a tag opens the note", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		tap(r, tag.x, tag.y);
		expect(r.opened, "the finger tap on the tag did not open the note").toHaveBeenCalledTimes(1);
		expect(r.opened).toHaveBeenCalledWith(NOTE, PDF, false);
		expect(picker.calls.length, "the finger tap on the tag opened the picker").toBe(0);
	});

	it("L6/B6: a palm (a touch the router swallows) lifting on the tag opens nothing", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		pointer(r, "pointermove", "pen", 500, 450, { buttons: 0 });
		pointer(r, "pointerdown", "touch", tag.x, tag.y, { pointerId: 31, isPrimary: false });
		expect(r.priv.router?.palmsBlocked, "premise: the router swallowed the palm").toBe(1);
		pointer(r, "pointerup", "touch", tag.x, tag.y, { pointerId: 31, isPrimary: false });
		r.click("touch", tag.x, tag.y, { optional: true });
		expect(r.opened, "a palm lifting on the tag opened the note").not.toHaveBeenCalled();
		expect(picker.calls.length, "a palm lifting on the tag opened the picker").toBe(0);
	});

	it("L6/B6: a finger dragged from the button scrolls the page and draws nothing", async () => {
		const r = await rig();
		const btn = selectAndFindButton(r);
		const before = inkOf(r);
		expect(r.scroller.scrollTop, "premise: the page starts at rest").toBe(0);
		fingerDrag(r, btn.x, btn.y);
		expect(r.scroller.scrollTop, "a finger dragged from the button did not scroll the page").toBeGreaterThan(0);
		expect(inkOf(r), "a finger dragged from the button drew or moved ink").toBe(before);
		expect(picker.calls.length, "a finger dragged from the button opened the picker").toBe(0);
	});

	it("L6/B6: a finger dragged from a tag scrolls the page and draws nothing", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		const before = inkOf(r);
		expect(r.scroller.scrollTop, "premise: the page starts at rest").toBe(0);
		fingerDrag(r, tag.x, tag.y);
		expect(r.scroller.scrollTop, "a finger dragged from the tag did not scroll the page").toBeGreaterThan(0);
		expect(inkOf(r), "a finger dragged from the tag drew ink").toBe(before);
		expect(r.opened, "a finger dragged from the tag opened the note").not.toHaveBeenCalled();
	});

	it("with mouse ink off, a click on a tag over a PDF link annotation opens only the note", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		pointer(r, "pointerdown", "mouse", tag.x, tag.y);
		pointer(r, "pointerup", "mouse", tag.x, tag.y);
		const click = r.click("mouse", tag.x, tag.y);
		expect(r.opened, "the click on the tag did not open the note").toHaveBeenCalledTimes(1);
		expect(r.opened).toHaveBeenCalledWith(NOTE, PDF, false);
		expect(click.stopped, "the click went on to the PDF's own link under the tag").toBe(true);
		expect(click.prevented, "the PDF's own link under the tag kept its default").toBe(true);
	});

	it("with pen ink off, a pen tap on a tag opens the note", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		setPenInk(false);
		const before = inkOf(r);
		pointer(r, "pointerdown", "pen", tag.x, tag.y);
		pointer(r, "pointerup", "pen", tag.x, tag.y);
		expect(inkOf(r), "premise: the pen with pen ink off drew nothing").toBe(before);
		r.click("pen", tag.x, tag.y);
		expect(r.opened, "the pen tap on the tag did not open the note").toHaveBeenCalledTimes(1);
		expect(r.opened).toHaveBeenCalledWith(NOTE, PDF, false);
	});

	it("B8: with mouse ink on, a click on a tag draws a dot and opens nothing", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		setMouseInk(true);
		const count = r.strokes().length;
		pointer(r, "pointerdown", "mouse", tag.x, tag.y);
		pointer(r, "pointerup", "mouse", tag.x, tag.y);
		expect(r.strokes().length, "the inking mouse's click on the tag made no dot").toBe(count + 1);
		expect(r.opened, "the inking mouse's click on the tag opened the note").not.toHaveBeenCalled();
		expect(picker.calls.length, "the inking mouse's click on the tag opened the picker").toBe(0);
	});

	it("B8: with mouse ink on, Ctrl+click on a tag opens the note on the lift and draws no dot", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		setMouseInk(true);
		const before = inkOf(r);
		pointer(r, "pointerdown", "mouse", tag.x, tag.y, { keys: { ctrlKey: true } });
		expect(r.opened, "the note opened at the press, not the lift").not.toHaveBeenCalled();
		pointer(r, "pointerup", "mouse", tag.x, tag.y, { keys: { ctrlKey: true } });
		expect(r.opened, "Ctrl+click on the tag did not open the note").toHaveBeenCalledTimes(1);
		expect(r.opened).toHaveBeenCalledWith(NOTE, PDF, false);
		expect(inkOf(r), "Ctrl+click on the tag drew a dot").toBe(before);
	});

	it("B8: under a macOS platform stub, Cmd+click on a tag opens the note on the lift and draws no dot", async () => {
		Platform.isMacOS = true;
		const r = await rig({ link: true });
		const tag = findTag(r);
		setMouseInk(true);
		const before = inkOf(r);
		pointer(r, "pointerdown", "mouse", tag.x, tag.y, { keys: { metaKey: true } });
		expect(r.opened, "the note opened at the press, not the lift").not.toHaveBeenCalled();
		pointer(r, "pointerup", "mouse", tag.x, tag.y, { keys: { metaKey: true } });
		expect(r.opened, "Cmd+click on the tag did not open the note").toHaveBeenCalledTimes(1);
		expect(r.opened).toHaveBeenCalledWith(NOTE, PDF, false);
		expect(inkOf(r), "Cmd+click on the tag drew a dot").toBe(before);
	});

	it("B9: the eraser end on the button presses it and erases nothing", async () => {
		const r = await rig();
		const btn = selectAndFindButton(r);
		r.pdfStore.commit(ID, inkNear("under", btn.x, btn.y));
		r.sync();
		expect(r.controller.pdfLinkChromeAt(1, btn), "premise: the button still answers where it was").toBe("button");
		const ids = r.strokes().map((s) => s.id).sort();
		expect(ids, "premise: the ink under the button is on the page").toContain("under");
		pointer(r, "pointerdown", "pen", btn.x, btn.y, { buttons: ERASER });
		pointer(r, "pointermove", "pen", btn.x + 1, btn.y, { buttons: ERASER });
		pointer(r, "pointerup", "pen", btn.x + 1, btn.y, { buttons: 0 });
		expect(picker.calls.length, "the eraser end on the button did not press it").toBe(1);
		expect(r.strokes().map((s) => s.id).sort(), "the eraser end on the button erased ink").toEqual(ids);
	});

	it("N5: a finger tap on a turned page's tag opens the note", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		r.turn(90);
		const [x, y] = turned(90, tag.x, tag.y);
		tap(r, x, y);
		expect(r.opened, "the finger tap on the turned page's tag did not open the note").toHaveBeenCalledTimes(1);
		expect(r.opened).toHaveBeenCalledWith(NOTE, PDF, false);
	});

	it("B8: a writing pen starts on a tag and leaves an ink stroke without opening it", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		const before = inkOf(r);
		const count = r.strokes().length;
		pointer(r, "pointerdown", "pen", tag.x, tag.y);
		pointer(r, "pointermove", "pen", tag.x + 18, tag.y);
		pointer(r, "pointermove", "pen", tag.x + 34, tag.y);
		pointer(r, "pointerup", "pen", tag.x + 34, tag.y);
		r.click("pen", tag.x, tag.y, { optional: true });
		expect(r.strokes(), "the tag swallowed a writing pen").toHaveLength(count + 1);
		expect(JSON.stringify(r.strokes().slice(0, count))).toBe(before);
		const stroke = r.strokes()[count]!;
		expect(stroke.points[0]!.x).toBeCloseTo(tag.x);
		expect(stroke.points[0]!.y).toBeCloseTo(tag.y);
		expect(stroke.points.at(-1)!.x).toBeGreaterThan(tag.x);
		expect(r.opened).not.toHaveBeenCalled();
		expect(picker.calls).toHaveLength(0);
	});

	it("B8: with a selection's button showing, a writing pen that starts on a tag leaves its stroke and opens nothing", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		selectAndFindButton(r);
		expect(r.controller.pdfLinkChromeAt(1, tag), "premise: the tag still answers with the button showing").toBe(LINK.id);
		const before = inkOf(r);
		const count = r.strokes().length;
		pointer(r, "pointerdown", "pen", tag.x, tag.y);
		pointer(r, "pointermove", "pen", tag.x + 18, tag.y);
		pointer(r, "pointermove", "pen", tag.x + 34, tag.y);
		pointer(r, "pointerup", "pen", tag.x + 34, tag.y);
		r.click("pen", tag.x, tag.y, { optional: true });
		expect(r.strokes(), "the tag swallowed a writing pen").toHaveLength(count + 1);
		expect(JSON.stringify(r.strokes().slice(0, count))).toBe(before);
		expect(r.opened).not.toHaveBeenCalled();
		expect(picker.calls).toHaveLength(0);
	});

	it("N5: a finger tap on a turned page's tag opens the note before a new link list is painted", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		r.turn(90);
		const again = { ...LINK, id: "link-again" };
		expect(r.pdfStore.setLinks(ID, [again]), "premise: the new list is taken").toBe(true);
		const [x, y] = turned(90, tag.x, tag.y);
		expect(r.controller.pdfLinkChromeAt(1, { x, y }), "the tag answers where the turned page shows it").toBe(again.id);
		tap(r, x, y);
		expect(r.opened, "the finger tap on the turned page's tag did not open the note").toHaveBeenCalledTimes(1);
		expect(r.opened).toHaveBeenCalledWith(NOTE, PDF, false);
	});

	it.each([0, 90] as const)("M1: held selection button uses the new frame before paint at %i degrees", async turn => {
		const r = await rig();
		r.lasso();
		expect([...r.priv.selected].sort()).toEqual(["a", "b"]);
		const old = { x: 165, y: 249 };
		const scaled = { x: 165 * 1.5, y: 223 * 1.5 + 26 };
		const hit = (p: typeof old) => r.controller.pdfLinkChromeAt(1, p);
		expect(hit(old)).toBe("button");
		expect(hit(scaled)).toBeNull();
		r.frame(turn, 1.5);
		expect(hit(old), "the previous spot no longer intercepts taps").toBeNull();
		expect(hit(scaled)).toBe(turn ? null : "button");
		r.sync();
		expect(hit(old)).toBeNull();
		expect(hit(scaled)).toBe(turn ? null : "button");
	});

	it("a new link list from another pane replaces the tag id before repaint", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		expect(r.controller.pdfLinkChromeAt(1, tag)).toBe(LINK.id);
		const next = { ...LINK, id: "other-link" };
		expect(r.pdfStore.setLinks(ID, [next])).toBe(true);
		expect(r.controller.pdfLinkChromeAt(1, tag)).toBe(next.id);
	});

	it.each(["tap", "click"])("a %s opens the replacement note before and after repaint", async action => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		const next = { ...LINK, id: "other-link", target: { path: "Replaced.md" } };
		expect(r.pdfStore.setLinks(ID, [next])).toBe(true);
		for (const painted of [false, true]) {
			if (painted) r.sync();
			if (action === "tap") tap(r, tag.x, tag.y);
			else {
				pointer(r, "pointerdown", "mouse", tag.x, tag.y);
				pointer(r, "pointerup", "mouse", tag.x, tag.y);
				r.click("mouse", tag.x, tag.y);
			}
			expect(r.opened.mock.calls).toEqual([[next.target.path, PDF, false]]);
			r.opened.mockClear();
		}
	});

	it("F4 N5: a finger tap on a turned page's tag opens the note before repaint", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		const links = r.pdfStore.links(ID);
		r.frame(90);
		const [x, y] = turned(90, tag.x, tag.y);
		expect(r.pdfStore.links(ID)).toBe(links);
		expect(r.controller.pdfLinkChromeAt(1, { x, y }), "the tag answers where the turned page shows it").toBe(LINK.id);
		expect(r.controller.pdfLinkChromeAt(1, tag)).toBeNull();
		tap(r, x, y);
		expect(r.opened, "the finger tap on the turned page's tag did not open the note").toHaveBeenCalledTimes(1);
		expect(r.opened).toHaveBeenCalledWith(NOTE, PDF, false);
	});

	it("F4: a zoom or moved ink changes the hit area before the next paint", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		r.frame(0, 1.5);
		expect(r.controller.pdfLinkChromeAt(1, tag)).toBeNull();
		const scaled = findTag(r);
		expect(scaled.x).toBeGreaterThan(tag.x + 50);
		r.sync();
		expect(r.controller.pdfLinkChromeAt(1, scaled)).toBe(LINK.id);
		r.pdfStore.replaceAllLive(ID, [inkNear("a", 80, 80), inkNear("b", 95, 95)]);
		expect(r.controller.pdfLinkChromeAt(1, scaled)).toBeNull();
		const moved = findTag(r);
		expect(moved.y).toBeLessThan(scaled.y - 80);
		tap(r, moved.x, moved.y);
		expect(r.opened).toHaveBeenCalledWith(NOTE, PDF, false);
	});

	it("B12: a controller the plugin has let go of gets no link host: no link is made and its tag opens nothing", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		r.lasso();
		r.letGo();
		expect(r.controller.linkHost(), "a let-go controller has no link host").toBeNull();
		picker.answer = async () => ({ path: "Other.md" });
		const writes = vi.spyOn(r.pdfStore, "putLinks");
		const asked = r.controller.linkSelected();
		expect((asked === null ? null : await asked) ?? "refused", "no link from a let-go controller").toBe("refused");
		expect(picker.calls, "no picker").toHaveLength(0);
		expect(writes).not.toHaveBeenCalled();
		expect(r.pdfStore.links(ID)).toEqual([LINK]);
		r.click("mouse", tag.x, tag.y);
		expect(r.opened, "a let-go controller's tag opened the note").not.toHaveBeenCalled();
	});

	it.each(["cancel", "switch"] as const)("B3: picker %s makes no link or history step", async (action) => {
		const r = await rig();
		r.lasso();
		const writes = vi.spyOn(r.pdfStore, "putLinks");
		const before = inkOf(r);
		let choose!: (answer: { path: string } | null) => void;
		picker.answer = () => new Promise((resolve) => { choose = resolve; });
		const pending = r.controller.linkSelected();
		expect(picker.calls).toHaveLength(1);
		if (action === "switch") vi.spyOn(r.controller, "documentId").mockReturnValue("another-pdf");
		choose(action === "cancel" ? null : { path: NOTE });
		expect(await pending).toBe(action === "cancel" ? "cancelled" : "refused");
		expect(writes).not.toHaveBeenCalled();
		expect(r.controller.history.depth).toEqual({ done: 0, undone: 0 });
		expect(inkOf(r)).toBe(before);
	});

	it("B12: a tag follows a rename made after the pane opened without writing ink", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		const writes = vi.spyOn(r.pdfStore, "putLinks");
		const before = inkOf(r);
		const host = r.controller.linkHost()!;
		const path = "Moved/Target.md";
		vi.spyOn(host.app.vault, "getFileByPath").mockImplementation((p) =>
			p === path ? { path, extension: "md" } as import("obsidian").TFile : null);
		host.renames.push([NOTE, path]);
		r.click("mouse", tag.x, tag.y);
		expect(r.opened, "the tag did not open the renamed note").toHaveBeenCalledWith(path, PDF, false);
		expect(writes).not.toHaveBeenCalled();
		expect(inkOf(r)).toBe(before);
	});

	it("B10: replacing a link has a separate undo and redo without touching strokes", async () => {
		const r = await rig({ link: true });
		const c = r.controller;
		const before = inkOf(r);
		r.lasso();
		picker.answer = async () => ({ path: "Other.md" });
		expect(await c.linkSelected()).toBe("linked");
		const after = r.pdfStore.links(ID);
		expect(after).toHaveLength(1);
		expect(after[0]!.target.path).toBe("Other.md");
		expect(c.history.depth).toEqual({ done: 1, undone: 0 });
		expect(c.historyStep(false)).toBe(true);
		expect(r.pdfStore.links(ID)).toEqual([LINK]);
		expect(inkOf(r)).toBe(before);
		expect(c.historyStep(true)).toBe(true);
		expect(r.pdfStore.links(ID)).toEqual(after);
		expect(inkOf(r)).toBe(before);
	});

	it("B3: turning the page with a picker open cannot link the previous selection", async () => {
		const r = await rig();
		r.lasso();
		picker.answer = async () => ({ path: NOTE });
		const request = r.controller.linkSelected();
		r.turn(90);
		expect(await request).toBe("refused");
		expect(r.pdfStore.links(ID)).toEqual([]);
	});

	it("B12: a missing note picker cannot repair a previous pane after a switch", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		vi.spyOn(r.controller.linkHost()!.app.vault, "getFileByPath").mockReturnValue(null);
		picker.answer = async () => ({ path: "Elsewhere.md" });
		const writes = vi.spyOn(r.pdfStore, "putLinks");
		r.click("mouse", tag.x, tag.y);
		expect(picker.calls).toHaveLength(1);
		r.controller.forgetHistory();
		await Promise.resolve();
		expect(writes, "a picker outlived its pane").not.toHaveBeenCalled();
	});

	it("B6: a compatibility mouse click from touch does not open a tag twice", async () => {
		const r = await rig({ link: true });
		const tag = findTag(r);
		tap(r, tag.x, tag.y);
		const click = r.scroller.handlers.get("click")!;
		click({ type: "click", pointerType: "mouse", sourceCapabilities: { firesTouchEvents: true },
			clientX: tag.x, clientY: tag.y, button: 0, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as Event);
		expect(r.opened).toHaveBeenCalledTimes(1);
	});

	it("B10: linking cannot drop a temporarily erased member of an earlier link", async () => {
		const r = await rig({ link: true });
		const kept = r.strokes().filter(s => s.id !== "b");
		r.pdfStore.replaceAll(ID, kept);
		r.lasso();
		expect(r.priv.selected).toEqual(["a"]);
		const writes = vi.spyOn(r.pdfStore, "putLinks");
		picker.answer = async () => ({ path: "Other.md" });
		expect(await r.controller.linkSelected(), "a link with no exact undo was written").toBe("refused");
		expect(writes).not.toHaveBeenCalled();
		expect(r.pdfStore.links(ID)).toEqual([LINK]);
		expect(r.strokes()).toEqual(kept);
		expect(r.controller.history.depth).toEqual({ done: 0, undone: 0 });
	});

	it("B10: undo after an external change leaves the newer links intact and releases earlier stroke history", async () => {
		const r = await rig({ link: true });
		pointer(r, "pointerdown", "pen", 430, 450);
		pointer(r, "pointerup", "pen", 430, 450);
		const c = r.controller;
		expect(r.strokes()).toHaveLength(3);
		r.lasso();
		picker.answer = async () => ({ path: "Other.md" });
		expect(await c.linkSelected()).toBe("linked");
		expect(c.history.depth.done).toBe(2);
		expect(r.pdfStore.setLinks(ID, [])).toBe(true);
		const writes = vi.spyOn(r.pdfStore, "putLinks");
		expect(c.historyStep(false), "a stale link blocked stroke undo").toBe(true);
		expect(c.history.depth).toEqual({ done: 1, undone: 0 });
		expect(r.strokes()).toHaveLength(3);
		expect(c.historyStep(false)).toBe(true);
		expect(r.strokes().map(s => s.id)).toEqual(["a", "b"]);
		expect(c.historyStep(true)).toBe(true);
		expect(r.strokes()).toHaveLength(3);
		expect(c.historyStep(true)).toBe(false);
		expect(r.pdfStore.links(ID)).toEqual([]);
		expect(writes).not.toHaveBeenCalled();
	});

	it("B10: link undo never writes a partial list after a stroke disappears", async () => {
		const r = await rig({ link: true });
		r.lasso();
		picker.answer = async () => ({ path: "Other.md" });
		expect(await r.controller.linkSelected()).toBe("linked");
		const links = r.pdfStore.links(ID);
		const kept = r.strokes().filter(s => s.id !== "b");
		r.pdfStore.replaceAll(ID, kept);
		const writes = vi.spyOn(r.pdfStore, "putLinks");
		expect(r.controller.historyStep(false)).toBe(true);
		expect(writes, "undo wrote a filtered link").not.toHaveBeenCalled();
		expect(r.pdfStore.links(ID)).toEqual(links);
		expect(r.strokes()).toEqual(kept);
		expect(r.controller.history.depth).toEqual({ done: 0, undone: 0 });
	});
});

async function tagPage(corners: number[][], reversed = false) {
	const r = await rig();
	const strokes = corners.map(([x, y], i) => {
		const s = inkNear("s" + i, x! + 8, y! + 8);
		return { ...s, bbox: { ...s.bbox, x: x!, y: y! } };
	});
	r.pdfStore.replaceAll(ID, strokes);
	const paths = [NOTE, "Replaced.md", "Third.md"];
	const links = strokes.map((s, i) => ({
		...LINK, id: "tag" + i, strokeIds: [s.id], target: { path: paths[i]! },
	}));
	if (reversed) links.reverse();
	expect(r.pdfStore.setLinks(ID, links)).toBe(true);
	const open = (i: number, x: number, y: number) => {
		expect.soft(r.controller.pdfLinkChromeAt(1, { x, y })).toBe(links[i]!.id);
		for (const touch of [true, false]) {
			r.opened.mockClear();
			if (touch) tap(r, x, y);
			else {
				pointer(r, "pointerdown", "mouse", x, y);
				pointer(r, "pointerup", "mouse", x, y);
				r.click("mouse", x, y);
			}
			expect.soft(r.opened.mock.calls).toEqual([[links[i]!.target.path, PDF, false]]);
		}
	};
	return { r, open };
}

for (const layout of ["coincident", "reversed", "apart", "three", "right edge", "before repaint"]) {
	it("each PDF tag opens its own note with " + layout + " strokes", async () => {
		const x = layout === "right edge" ? 598 : 100;
		const apart = layout === "apart";
		const corners = [[x, 100], [x, apart ? 200 : 100]];
		if (layout === "three") corners.push([x, 100]);
		const { r, open } = await tagPage(corners, layout === "reversed");
		for (const painted of [false, true]) {
			if (painted) r.sync();
			for (const [i, point] of corners.entries()) {
				const cx = x - 9 + (apart ? 0 : i * (x === 598 ? -12 : 12));
				const cy = point[1]! - 9;
				open(i, cx, cy);
				if (apart) {
					expect(r.controller.pdfLinkChromeAt(1, { x: cx - 6, y: cy - 6 })).toBe("tag" + i);
					expect(r.controller.pdfLinkChromeAt(1, { x: cx + 6.1, y: cy })).toBeNull();
				}
			}
		}
	});
}

for (const deg of [90, 270] as const) {
	for (const zoom of [1, 0.75]) {
		it("coincident tags turn " + deg + " degrees at zoom " + zoom, async () => {
			const { r, open } = await tagPage([[300, 400], [300, 400]]);
			r.frame(deg, zoom);
			for (const painted of [false, true]) {
				if (painted) r.sync();
				for (const i of [0, 1]) {
					const [x, y] = turned(deg, 300 + (12 * i - 9) / zoom, 400 - 9 / zoom);
					open(i, x * zoom, y * zoom);
				}
			}
		});
	}
}

for (const gap of [6, 8]) {
	it("the last painted tag gets the shared pixels at a gap of " + gap, async () => {
		const { open, r } = await tagPage([[30, 30], [30 + gap, 30]]);
		r.frame(0, 2);
		open(0, 51, 51);
		open(1, 51 + gap * 2, 51);
		r.frame(0, 1);
		r.sync();
		open(0, 17, 21);
		open(1, 24, 21);
		open(1, 26 + gap, 21);
	});
}

it("three partially overlapping tags each have a reachable spot", async () => {
	const { r, open } = await tagPage([[30, 30], [40, 30], [35, 30]]);
	r.frame(0, 2);
	open(2, 61, 51);
	r.frame(0, 1);
	r.sync();
	open(0, 18, 21);
	open(1, 31, 21);
	open(2, 38, 21);
});

for (const corner of ["top left", "bottom right"]) {
	it("two tags clamped at the " + corner + " stay reachable", async () => {
		const top = corner === "top left";
		const { r, open } = await tagPage(top ? [[4, 4], [12, 12]] : [[600, 800], [599, 799]]);
		r.frame(0, 0.75);
		r.sync();
		open(0, top ? 6 : 441, top ? 6 : 591);
		open(1, top ? 18 : 429, top ? 6 : 591);
	});
}

it("a mouse click without a pointer type opens the PDF tag", async () => {
	const { r } = await tagPage([[100, 100]]);
	r.scroller.handlers.get("click")!({
		type: "click", button: 0, buttons: 0, clientX: 91, clientY: 91,
		preventDefault() {}, stopPropagation() {}, target: r.scroller,
	} as unknown as Event);
	expect(r.opened).toHaveBeenCalledWith(NOTE, PDF, false);
});

describe("a note picked for PDF ink is named in one notice", () => {
	const said = (name: string) => `Linked to ${name}. Tap the link icon to open it.`;
	const pick = (path: string | null) => {
		picker.answer = async () => path && { path, name: path.split("/").at(-1) };
	};
	const landed = async () => {
		for (let i = 0; i < 10; i++) await Promise.resolve();
	};
	const linkTo = async (r: Rig, path: string | null) => {
		pick(path);
		const btn = selectAndFindButton(r);
		pointer(r, "pointerdown", "pen", btn.x, btn.y);
		pointer(r, "pointerup", "pen", btn.x, btn.y);
		await landed();
	};
	const targets = (r: Rig) => r.pdfStore.links(ID).map((l) => l.target.path);

	it("a new link: the note's file name with its ending and no folder, once", async () => {
		const r = await rig();
		await linkTo(r, NOTE);
		expect(targets(r), "premise: the link is set").toEqual([NOTE]);
		expect(shown).toEqual([said("Target.md")]);
	});

	it("a link pointed at another note, from the button and from the icon of a note that is gone", async () => {
		const r = await rig({ link: true });
		await linkTo(r, "Third.md");
		expect(targets(r), "premise: the button changed the note").toEqual(["Third.md"]);
		expect(shown).toEqual([said("Third.md")]);
		shown.length = 0;
		r.sync();
		vi.spyOn(r.controller.linkHost()!.app.vault, "getFileByPath").mockReturnValue(null);
		pick("Replaced.md");
		const tag = r.spot(isTag)!;
		r.click("mouse", tag.x, tag.y);
		await landed();
		expect(targets(r), "premise: the icon changed the note").toEqual(["Replaced.md"]);
		expect(shown).toEqual(["Handwriting: the linked note is gone; pick a note to link again", said("Replaced.md")]);
	});

	it("nothing more when the picker is closed without a pick", async () => {
		const r = await rig();
		await linkTo(r, NOTE);
		await linkTo(r, null);
		expect(picker.calls, "premise: the picker opened twice").toHaveLength(2);
		expect(shown).toEqual([said("Target.md")]);
	});

	it("nothing more on undo and redo", async () => {
		const r = await rig();
		await linkTo(r, NOTE);
		expect(r.controller.historyStep(false)).toBe(true);
		expect(targets(r), "premise: undone").toEqual([]);
		expect(r.controller.historyStep(true)).toBe(true);
		expect(targets(r), "premise: redone").toEqual([NOTE]);
		expect(shown).toEqual([said("Target.md")]);
	});

	it("nothing more for a link that comes from another pane or device", async () => {
		const r = await rig();
		await linkTo(r, NOTE);
		expect(r.pdfStore.setLinks(ID, [{ ...LINK, target: { path: "Third.md" } }]), "premise: the other link is taken").toBe(true);
		r.controller.refresh();
		r.sync();
		expect(shown).toEqual([said("Target.md")]);
	});

	it("nothing more when the same note is picked again, also under a new name", async () => {
		const r = await rig();
		await linkTo(r, NOTE);
		await linkTo(r, NOTE);
		const moved = "Moved/Plan.md", host = r.controller.linkHost()!;
		vi.spyOn(host.app.vault, "getFileByPath").mockImplementation((p) => p === moved ? { path: moved } as import("obsidian").TFile : null);
		host.renames.push([NOTE, moved]);
		await linkTo(r, moved);
		expect(picker.calls, "premise: three picks").toHaveLength(3);
		expect(shown).toEqual([said("Target.md")]);
	});

	it("a link that could not be set names no note", async () => {
		const r = await rig();
		await linkTo(r, NOTE);
		vi.spyOn(r.pdfStore, "putLinks").mockReturnValue(false);
		await linkTo(r, "Third.md");
		expect(targets(r), "premise: refused").toEqual([NOTE]);
		expect(shown).toEqual([said("Target.md"), NOT_READY]);
	});
});

it("a middle tag keeps a hit area between two later tags", async () => {
	const { r } = await tagPage([[36, 30], [30, 30], [42, 30]]);
	const seen = new Set<string | null>();
	for (let x = 10; x <= 70; x++) seen.add(r.controller.pdfLinkChromeAt(1, { x, y: 21 }));
	for (const id of ["tag0", "tag1", "tag2"]) expect(seen.has(id)).toBe(true);
});
