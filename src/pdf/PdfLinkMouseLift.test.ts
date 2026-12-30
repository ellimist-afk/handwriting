import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { InkStroke, computeBBox } from "../ink/Stroke";
import type { PenSample } from "../input/PointerRouter";
import { emptyPage } from "../model/PageData";
import type { PageData, PdfLinkData } from "../model/PageData";
import { resetTipModeForTest } from "../inline/TipMode";
import { clearToolPicked, setMouseInk } from "../inline/MouseInk";
import { resetPenInkForTest } from "../inline/PenInk";
import { fakeEl, installFakeWindow, penEvent, type Handler } from "../../test/routerHarness";
import { PdfInkStore } from "./PdfInkStore";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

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

const probes = vi.hoisted(() => new Map<unknown, unknown>());
vi.mock("./PdfViewerProbe", () => ({
	probeViewer: (root: unknown) => probes.get(root) ?? null,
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
const SIDE = 2;
const LINK: PdfLinkData = { id: "link-1", page: 1, strokeIds: ["a", "b"], target: { path: NOTE } };
const OTHER = "Notes/Other.md";
const TWIN: PdfLinkData = { id: "link-2", page: 1, strokeIds: ["c", "d"], target: { path: OTHER } };
const AROUND = [[110, 160], [230, 160], [230, 260], [110, 260], [110, 160]] as const;
const EARS = ["pointerdown", "pointerup", "click"] as const;

type Scroller = ReturnType<typeof fakeEl> & Record<string, unknown> & { ears: Map<string, Set<Handler>> };

interface Priv {
	mounted: boolean;
	bindTo(el: unknown): void;
	sync(): void;
	invalidateProbe(): void;
	router: { dispose(): void } | null;
	selected: string[];
	penDown(s: PenSample, ev?: PointerEvent): void;
	penRaw(s: PenSample[], ev?: PointerEvent): void;
	penUp(ev?: PointerEvent): void;
}

interface Pane {
	controller: PdfInkController;
	priv: Priv;
	scroller: Scroller;
	sync(zoom?: number): void;
	rebuild(): Scroller;
}

interface Spot {
	x: number;
	y: number;
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

let cleanups: Array<() => void> = [];
let now = 1000;
const next = (dt = 20): number => (now += dt);

function inkNear(id: string, cx: number, cy: number): InkStroke {
	const points = [-4, 0, 4].map((d, i) => ({ x: cx + d, y: cy + d, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#000000", width: 2, points, bbox: computeBBox(points, 4), createdAt: 0, page: 1 };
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

function newPage(): Record<string, unknown> {
	const layer = { getAttribute: (n: string) => (n === "data-main-rotation" ? "0" : null) };
	const page: Record<string, unknown> = {
		clientWidth: PAGE_W,
		clientHeight: PAGE_H,
		createEl: () => {
			const c: Record<string, unknown> = {
				width: 300,
				height: 150,
				parentElement: page,
				setAttribute: () => {},
				remove() {
					c.parentElement = null;
				},
				setCssStyles: () => {},
				setCssProps: () => {},
				toggleClass: () => {},
				classList: { add: () => {}, remove: () => {} },
				addEventListener: () => {},
				removeEventListener: () => {},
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
	return page;
}

function newScroller(page: unknown): Scroller {
	const scroller = fakeEl() as unknown as Scroller;
	const ears = new Map<string, Set<Handler>>();
	Object.assign(scroller, {
		ears,
		clientLeft: 0,
		clientTop: 0,
		clientWidth: 800,
		clientHeight: 600,
		scrollWidth: 800,
		scrollHeight: 1600,
		addEventListener: (type: string, h: Handler) => {
			let set = ears.get(type);
			if (!set) ears.set(type, (set = new Set()));
			set.add(h);
		},
		removeEventListener: (type: string, h: Handler) => void ears.get(type)?.delete(h),
		querySelector: (sel: string) => (/data-page-number="1"/.test(sel) ? page : null),
		querySelectorAll: () => [],
		createDiv: () => {
			const plain = () => ({
				setAttribute: () => {},
				remove: () => {},
				classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
				setCssStyles: () => {},
				parentElement: scroller as unknown,
			});
			const viewport: Record<string, unknown> = plain();
			viewport.createDiv = () => ({ ...plain(), parentElement: viewport });
			return viewport;
		},
	});
	return scroller;
}

async function rig(opts: { link?: boolean; twin?: boolean; panes?: number } = {}) {
	const files = new Map([
		[PDF, { path: PDF, name: "A.pdf", basename: "A", extension: "pdf" }],
		[NOTE, { path: NOTE, name: "Target.md", basename: "Target", extension: "md" }],
		[OTHER, { path: OTHER, name: "Other.md", basename: "Other", extension: "md" }],
	]);
	const win = {
		devicePixelRatio: 1,
		navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
		setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
		clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
		requestAnimationFrame: () => 0,
		cancelAnimationFrame: () => {},
		getComputedStyle: () => ({ position: "relative", getPropertyValue: () => "" }),
	};
	const roots = Array.from({ length: opts.panes ?? 1 }, () => ({ isConnected: true, ownerDocument: { defaultView: win } }) as unknown as HTMLElement);
	const leaves = roots.map((containerEl) => ({ view: { file: files.get(PDF), containerEl } }));
	const page: PageData = {
		...emptyPage(ID),
		strokes: [
			inkNear("a", 150, 200),
			inkNear("b", 180, 215),
			...(opts.twin ? [inkNear("c", 150, 200), inkNear("d", 180, 215)] : []),
		],
		pdfLinks: opts.link === false ? [] : opts.twin ? [LINK, TWIN] : [LINK],
	};
	const store = new PdfInkStore();
	store.attachHost({ load: async () => ({ data: page }) as never, schedule: () => {}, notice: () => {} });
	const opened = vi.fn();
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown> & {
		syncPdfControllers(): void;
		pdfInk: Map<unknown, PdfInkController>;
	};
	const vault = { getFileByPath: (p: string) => files.get(p) ?? null, getAbstractFileByPath: (p: string) => files.get(p) ?? null };
	Object.assign(plugin, {
		app: {
			workspace: { getLeavesOfType: (type: string) => (type === "pdf" ? leaves : []), openLinkText: opened, onLayoutReady: () => {} },
			vault,
			metadataCache: { getFirstLinkpathDest: (p: string) => files.get(p) ?? null },
		},
		settings: { inkPdfColorMode: "darken", linkRenames: [] },
		pdfStore: store,
		pdfInk: new Map(),
		pdfIds: new Map(roots.map((root) => [root, ID])),
		pdfFiles: new Map(),
		pdfCalibration: false,
		resolvePdfId: () => Promise.resolve(),
	});
	await store.ensureLoaded(ID);
	expect(store.inkReady(ID), "premise: the ink file was read").toBe(true);
	plugin.syncPdfControllers();

	const panes = roots.map((root): Pane => {
		const controller = plugin.pdfInk.get(root);
		if (!controller) throw new Error("the plugin built no controller for the pdf leaf");
		setViewTurnSource(controller, () => 0);
		const priv = controller as unknown as Priv;
		const pageEl = newPage();
		const pane: Pane = {
			controller,
			priv,
			scroller: newScroller(pageEl),
			sync: (zoom = 1) => {
				const widthPx = PAGE_W * zoom, heightPx = PAGE_H * zoom;
				Object.assign(pageEl, { clientWidth: widthPx, clientHeight: heightPx });
				priv.invalidateProbe();
				probes.set(root, {
					scroller: pane.scroller,
					scaleFactor: zoom,
					scaleSource: "test",
					pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx, heightPx, hasCanvas: true }],
				});
				priv.sync();
			},
			rebuild: () => {
				const old = pane.scroller;
				pane.scroller = newScroller(pageEl);
				priv.bindTo(pane.scroller);
				pane.sync();
				return old;
			},
		};
		cleanups.push(() => priv.router?.dispose());
		priv.mounted = true;
		priv.bindTo(pane.scroller);
		pane.sync();
		return pane;
	});
	return { panes, pane: panes[0]!, store, opened, vault };
}

interface Send {
	at?: number;
	button?: number;
	detail?: number;
	pointerType?: string;
	keys?: Record<string, boolean>;
}

function send(p: Pane, type: string, { x, y }: { x: number; y: number }, o: Send = {}): { prevented: boolean; stopped: boolean } {
	const sent = { prevented: false, stopped: false };
	const button = o.button ?? 0, pen = o.pointerType === "pen";
	const down = type === "pointerdown" || type === "pointermove";
	const ev = {
		...penEvent(type, o.at ?? next(), {
			x,
			y,
			pointerType: o.pointerType ?? "mouse",
			pointerId: pen ? 7 : 1,
			buttons: down ? [1, 4, 2][button]! : 0,
			pressure: down ? 0.5 : 0,
		}),
		button,
		detail: type === "click" ? (o.detail ?? 1) : 0,
		ctrlKey: false,
		metaKey: false,
		shiftKey: false,
		altKey: false,
		...o.keys,
		target: p.scroller,
		preventDefault: () => void (sent.prevented = true),
		stopPropagation: () => void (sent.stopped = true),
		stopImmediatePropagation: () => void (sent.stopped = true),
	};
	for (const h of [...(p.scroller.ears.get(type) ?? [])]) h(ev as unknown as Event);
	return sent;
}
const press = (p: Pane, at: { x: number; y: number }, o?: Send) => send(p, "pointerdown", at, o);
const lift = (p: Pane, at: { x: number; y: number }, o?: Send) => send(p, "pointerup", at, o);
const click = (p: Pane, at: { x: number; y: number }, o?: Send) => send(p, "click", at, o);

function find(p: Pane, want: (hit: string | null) => boolean): Spot {
	const hits: { x: number; y: number }[] = [];
	for (let y = 0; y <= 500; y += 2) for (let x = 0; x <= 400; x += 2) if (want(p.controller.pdfLinkChromeAt(1, { x, y }))) hits.push({ x, y });
	expect(hits.length, "premise: it is on the page").toBeGreaterThan(0);
	const xs = hits.map((h) => h.x), ys = hits.map((h) => h.y);
	const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
	return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, x0, y0, x1, y1 };
}
const icon = (p: Pane): Spot => find(p, (hit) => hit !== null && hit !== "button");

function linkButton(p: Pane): Spot {
	const at = ([x, y]: readonly [number, number]): PenSample => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
	const ev = { pointerType: "pen", buttons: SIDE, button: -1 } as unknown as PointerEvent;
	p.priv.penDown(at(AROUND[0]), ev);
	for (const point of AROUND.slice(1)) p.priv.penRaw([at(point)], ev);
	p.priv.penUp(ev);
	p.sync();
	expect([...p.priv.selected].sort(), "premise: both strokes are held").toEqual(["a", "b"]);
	return find(p, (hit) => hit === "button");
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
	now = 1000;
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
	probes.clear();
	vi.restoreAllMocks();
	setMouseInk(false);
	resetPenInkForTest();
	resetTipModeForTest();
	clearToolPicked();
});

describe("the link icon on a PDF under a mouse that may not draw", () => {
	it("a press and a lift with no click behind them open the note once", async () => {
		const { pane, opened } = await rig(), at = icon(pane);
		press(pane, at);
		expect(opened, "at the press").not.toHaveBeenCalled();
		lift(pane, at);
		expect(opened.mock.calls).toEqual([[NOTE, PDF, false]]);
	});

	it("the link made with the button and the picker opens at the first press and lift behind it", async () => {
		const { pane, opened, store } = await rig({ link: false });
		const button = linkButton(pane);
		picker.answer = async () => ({ path: NOTE, name: "Target.md" });
		press(pane, button);
		lift(pane, button);
		click(pane, button);
		for (let i = 0; i < 10; i++) await Promise.resolve();
		expect(store.links(ID), "premise: the link is made").toHaveLength(1);
		pane.sync();
		const at = icon(pane);
		press(pane, at);
		lift(pane, at);
		expect(opened.mock.calls).toEqual([[NOTE, PDF, false]]);
		expect(picker.calls).toHaveLength(1);
	});

	it("the click behind the lift opens nothing more and is kept from the app", async () => {
		const { pane, opened } = await rig(), at = icon(pane);
		press(pane, at);
		lift(pane, at);
		expect(opened, "at the lift").toHaveBeenCalledTimes(1);
		expect(click(pane, at)).toEqual({ prevented: true, stopped: true });
		expect(opened, "behind the click").toHaveBeenCalledTimes(1);
	});

	it.each([true, false])("the next press opens again, the first one's click sent: %s", async (sent) => {
		const { pane, opened } = await rig(), at = icon(pane);
		press(pane, at);
		lift(pane, at);
		if (sent) click(pane, at);
		press(pane, at);
		lift(pane, at);
		click(pane, at);
		expect(opened).toHaveBeenCalledTimes(2);
	});

	it("a click that stayed out leaves nothing that takes a later click beside the icon", async () => {
		const { pane, opened } = await rig(), at = icon(pane), beside = { x: at.x1 + 40, y: at.y };
		press(pane, at);
		lift(pane, at);
		expect(click(pane, beside, { detail: 0 }), "a click made by a key").toEqual({ prevented: false, stopped: false });
		press(pane, beside);
		lift(pane, beside);
		expect(click(pane, beside), "the next press's click").toEqual({ prevented: false, stopped: false });
		expect(opened).toHaveBeenCalledTimes(1);
	});

	it("the press and the lift go on to the viewer, on the icon and beside it", async () => {
		const { pane } = await rig(), at = icon(pane);
		for (const spot of [at, { x: at.x1 + 40, y: at.y }]) {
			expect(press(pane, spot)).toEqual({ prevented: false, stopped: false });
			expect(lift(pane, spot)).toEqual({ prevented: false, stopped: false });
		}
	});

	it("a lift beside the icon, or a press beside it, opens nothing", async () => {
		const { pane, opened } = await rig(), at = icon(pane), beside = { x: at.x0 - 4, y: at.y };
		expect(pane.controller.pdfLinkChromeAt(1, beside), "premise: beside the icon").toBeNull();
		const near = { x: at.x0, y: at.y };
		press(pane, near);
		lift(pane, beside);
		press(pane, beside);
		lift(pane, near);
		expect(opened).not.toHaveBeenCalled();
	});

	it("a press on one icon and a lift on the one right beside it open neither note", async () => {
		const { pane, opened } = await rig({ twin: true });
		const one = find(pane, (hit) => hit === LINK.id), two = find(pane, (hit) => hit === TWIN.id);
		const from = { x: one.x1, y: one.y }, to = { x: two.x0, y: two.y };
		expect(Math.hypot(to.x - from.x, to.y - from.y), "premise: as near as a tap may move").toBeLessThanOrEqual(8);
		press(pane, from);
		lift(pane, to);
		expect(opened, "from one to the other").not.toHaveBeenCalled();
		for (const spot of [from, to]) {
			press(pane, spot);
			lift(pane, spot);
		}
		expect(opened.mock.calls, "each by itself").toEqual([[NOTE, PDF, false], [OTHER, PDF, false]]);
	});

	it.each<[string, (p: Pane) => void]>([
		["scroll", (p) => {
			p.scroller.scrollTop = 40;
			send(p, "scroll", { x: 0, y: 0 });
		}],
		["zoom", (p) => p.sync(2)],
	])("a %s between the press and the lift takes the icon from under the mouse and nothing opens", async (_name, move) => {
		const { pane, opened } = await rig(), at = icon(pane);
		press(pane, at);
		move(pane);
		lift(pane, at);
		expect(opened, "at the old place").not.toHaveBeenCalled();
		const { x, y } = icon(pane), there = { x, y: y - pane.scroller.scrollTop };
		press(pane, there);
		lift(pane, there);
		expect(opened, "at the new place").toHaveBeenCalledTimes(1);
	});

	it.each<[string, (at: Spot) => Record<string, number>]>([
		["right", (at) => ({ clientWidth: at.x })],
		["bottom", (at) => ({ clientHeight: at.y })],
		["left", (at) => ({ clientLeft: at.x + 1 })],
		["top", (at) => ({ clientTop: at.y + 1 })],
	])("a press on the pane's scroll bar or border at the %s opens no icon under it", async (side, box) => {
		const { pane, opened } = await rig(), at = icon(pane);
		Object.assign(pane.scroller, box(at));
		press(pane, at);
		lift(pane, at);
		expect(opened, "on the bar").not.toHaveBeenCalled();
		const clear = side === "right" || side === "bottom" ? { x: at.x0, y: at.y0 } : { x: at.x1, y: at.y1 };
		press(pane, clear);
		lift(pane, clear);
		expect(opened, "on the part of the icon beside the bar").toHaveBeenCalledTimes(1);
	});

	it("a press that moved too far on the icon opens nothing at its lift; its click opens as before", async () => {
		const { pane, opened } = await rig(), at = icon(pane);
		expect(Math.hypot(at.x1 - at.x0, at.y1 - at.y0), "premise: the icon is wider than a tap may move").toBeGreaterThan(8);
		press(pane, { x: at.x0, y: at.y0 });
		lift(pane, { x: at.x1, y: at.y1 });
		expect(opened, "at the lift").not.toHaveBeenCalled();
		click(pane, { x: at.x1, y: at.y1 });
		expect(opened, "behind the click").toHaveBeenCalledTimes(1);
	});

	it("a press held too long opens nothing at its lift; its click opens as before", async () => {
		const { pane, opened } = await rig(), at = icon(pane);
		press(pane, at, { at: 5000 });
		lift(pane, at, { at: 5501 });
		expect(opened, "at the lift").not.toHaveBeenCalled();
		click(pane, at);
		expect(opened, "behind the click").toHaveBeenCalledTimes(1);
		press(pane, at, { at: 6000 });
		lift(pane, at, { at: 6500 });
		expect(opened, "at the limit").toHaveBeenCalledTimes(2);
	});

	it.each([
		["the right button", 2, 2],
		["the middle button", 1, 1],
		["left and right, the right one last", 0, 2],
	])("%s opens nothing", async (_name, down, up) => {
		const { pane, opened } = await rig(), at = icon(pane);
		press(pane, at, { button: down });
		lift(pane, at, { button: up });
		expect(opened).not.toHaveBeenCalled();
	});

	it.each(["ctrlKey", "metaKey", "shiftKey", "altKey"])("with %s held the note opens at the click, as before", async (key) => {
		const { pane, opened } = await rig(), at = icon(pane), keys = { [key]: true };
		press(pane, at, { keys });
		lift(pane, at, { keys });
		expect(opened, "at the lift").not.toHaveBeenCalled();
		click(pane, at, { keys });
		expect(opened, "behind the click").toHaveBeenCalledTimes(1);
	});

	it("an icon whose note is gone asks for another note once", async () => {
		const { pane, opened, vault } = await rig(), at = icon(pane);
		vi.spyOn(vault, "getFileByPath").mockReturnValue(null);
		press(pane, at);
		lift(pane, at);
		expect(picker.calls, "at the lift").toHaveLength(1);
		click(pane, at);
		expect(picker.calls, "behind the click").toHaveLength(1);
		expect(opened).not.toHaveBeenCalled();
	});
});

it("the link button opens its picker at the click and once", async () => {
	const { pane, opened } = await rig(), button = linkButton(pane);
	press(pane, button);
	lift(pane, button);
	expect(picker.calls, "at the lift").toHaveLength(0);
	expect(click(pane, button)).toEqual({ prevented: true, stopped: true });
	expect(picker.calls, "behind the click").toHaveLength(1);
	expect(opened).not.toHaveBeenCalled();
});

describe("a mouse that may draw", () => {
	it("draws a dot on the icon with a plain press and opens nothing", async () => {
		const { pane, opened, store } = await rig(), at = icon(pane);
		setMouseInk(true);
		press(pane, at);
		lift(pane, at);
		click(pane, at);
		expect(store.strokes(ID)).toHaveLength(3);
		expect(opened).not.toHaveBeenCalled();
	});

	it.each([false, true])("opens nothing at the lift when mouse ink turns over during the press, on before: %s", async (before) => {
		const { pane, opened } = await rig(), at = icon(pane);
		setMouseInk(before);
		press(pane, at);
		setMouseInk(!before);
		lift(pane, at);
		expect(opened).not.toHaveBeenCalled();
	});

	it("opens the note once at the lift with Ctrl held", async () => {
		const { pane, opened, store } = await rig(), at = icon(pane), keys = { ctrlKey: true };
		setMouseInk(true);
		press(pane, at, { keys });
		lift(pane, at, { keys });
		expect(opened, "at the lift").toHaveBeenCalledTimes(1);
		click(pane, at, { keys });
		expect(opened, "behind the click").toHaveBeenCalledTimes(1);
		expect(store.strokes(ID)).toHaveLength(2);
	});
});

it("while a pen's trailing click is kept from the app a mouse's lift opens nothing", async () => {
	const { pane, opened } = await rig(), at = icon(pane), far = { x: 430, y: 450 };
	const t = performance.now(), clock = vi.spyOn(performance, "now").mockReturnValue(t);
	press(pane, far, { pointerType: "pen" });
	lift(pane, far, { pointerType: "pen" });
	press(pane, at);
	lift(pane, at);
	expect(opened, "right behind the pen").not.toHaveBeenCalled();
	clock.mockReturnValue(t + 351);
	press(pane, at);
	lift(pane, at);
	expect(opened, "351 ms behind the pen").toHaveBeenCalledTimes(1);
});

describe("the panes", () => {
	it("a press in one pane and a lift in the other of the same PDF open nothing, and a lift's click is its own pane's", async () => {
		const { panes, opened } = await rig({ panes: 2 });
		const [a, b] = [panes[0]!, panes[1]!], at = icon(a);
		expect(icon(b), "premise: both show the icon").toEqual(at);
		press(a, at);
		lift(b, at);
		expect(opened, "pressed in one, lifted in the other").not.toHaveBeenCalled();
		press(a, at);
		lift(a, at);
		expect(opened, "pressed and lifted in one").toHaveBeenCalledTimes(1);
		click(b, at);
		expect(opened, "a click in the other pane").toHaveBeenCalledTimes(2);
		click(a, at);
		expect(opened, "the click behind the lift").toHaveBeenCalledTimes(2);
	});

	it("a pane closed between the press and the lift opens nothing and leaves no ear behind", async () => {
		const { pane, opened } = await rig(), at = icon(pane), router = pane.priv.router!;
		press(pane, at);
		pane.controller.unmount();
		lift(pane, at);
		click(pane, at);
		expect(opened).not.toHaveBeenCalled();
		router.dispose();
		for (const type of EARS) expect(pane.scroller.ears.get(type)?.size, type).toBe(0);
	});

	it("a viewer built anew leaves no ear on the old scroller and opens on the new one", async () => {
		const { pane, opened } = await rig(), at = icon(pane);
		const ears = EARS.map((type) => pane.scroller.ears.get(type)!.size);
		press(pane, at);
		const old = pane.rebuild();
		for (const type of EARS) expect(old.ears.get(type)?.size, type).toBe(0);
		expect(EARS.map((type) => pane.scroller.ears.get(type)!.size)).toEqual(ears);
		lift(pane, at);
		expect(opened, "pressed on the old one, lifted on the new").not.toHaveBeenCalled();
		press(pane, at);
		lift(pane, at);
		expect(opened).toHaveBeenCalledTimes(1);
	});

	it("a pane bound again to the same scroller, as when its window changes, opens once", async () => {
		const { pane, opened } = await rig(), at = icon(pane);
		pane.priv.bindTo(pane.scroller);
		press(pane, at);
		lift(pane, at);
		expect(opened).toHaveBeenCalledTimes(1);
	});
});
