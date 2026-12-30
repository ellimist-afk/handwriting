import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin, { HandwritingSettingTab } from "../main";
import { PdfInkController } from "./PdfInkController";
import {
	EXPORT_MIN_CONTRAST,
	contrastRatio,
	relativeLuminance,
	resetInkTheme,
} from "../ink/InkTheme";
import { InkStroke, computeBBox } from "../ink/Stroke";

const PAGE_W = 600;
const PAGE_H = 800;
const SCALE = 2;
const K = 4;

const WHITE_PAGE = "#ffffff";
const DARK_PAGE = "#202020";
const FAINT = "#f4f4f2";
const BLACK = "#000000";

function lum(color: string): number {
	const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
	if (!m) throw new Error(`not a #rrggbb colour: ${color}`);
	const n = Number.parseInt(m[1]!, 16);
	return relativeLuminance((n >> 16) & 255, (n >> 8) & 255, n & 255);
}
const contrastOn = (ink: string, page: string): number => contrastRatio(lum(ink), lum(page));

function strokeOf(id: string, color: string): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: 100 + i * 10, y: 120 + i * 3, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color, width: 3, points, bbox: computeBBox(points, 3), createdAt: 0, page: 1 };
}

interface Call {
	op: "fill" | "stroke" | "fillRect" | "drawImage" | "getImageData";
	color: string;
	args: unknown[];
}

function recordingCtx(calls: Call[], failFill: () => boolean = () => false): CanvasRenderingContext2D {
	const state: Record<string, unknown> = { fillStyle: "#000000", strokeStyle: "#000000", globalAlpha: 1 };
	const methods: Record<string, (...a: unknown[]) => unknown> = {
		fill: (...args) => {
			if (failFill()) throw new Error("paint failed mid-snip");
			calls.push({ op: "fill", color: String(state.fillStyle), args });
		},
		stroke: (...args) => void calls.push({ op: "stroke", color: String(state.strokeStyle), args }),
		fillRect: (...args) => void calls.push({ op: "fillRect", color: String(state.fillStyle), args }),
		drawImage: (...args) => void calls.push({ op: "drawImage", color: "", args }),
		getImageData: (...args) => {
			calls.push({ op: "getImageData", color: "", args });
			throw new Error("the snip read page pixels back");
		},
	};
	return new Proxy(state, {
		get: (t, p) => (typeof p === "string" && p in methods ? methods[p] : p in t ? t[p as string] : () => undefined),
		set: (t, p, v) => {
			t[p as string] = v;
			return true;
		},
	}) as unknown as CanvasRenderingContext2D;
}

function inkColours(calls: readonly Call[]): string[] {
	const pageAt = calls.findIndex((c) => c.op === "drawImage");
	return calls.slice(pageAt + 1).filter((c) => c.op === "fill" || c.op === "stroke").map((c) => c.color);
}

const proto = HandwritingPlugin.prototype as unknown as {
	loadSettings(this: unknown): Promise<void>;
	syncPdfControllers(this: unknown): void;
};

interface SnipCanvas {
	width: number;
	height: number;
	calls: Call[];
}

interface Rig {
	controller: PdfInkController;
	tab: { setControlValue(key: string, value: unknown): void };
	settings: Record<string, unknown>;
	strokes: InkStroke[];
	viewerCanvas: object;
	snips: SnipCanvas[];
	writes: string[];
	holdEncode(): void;
	releaseEncode(): void;
	encodePending(): boolean;
	failNextPaint(): void;
	selectAll(): void;
	paintOverlay(): string[];
}

async function rig(raw: Record<string, unknown>, pageColour: string, strokes: InkStroke[]): Promise<Rig> {
	const g = globalThis as unknown as Record<string, unknown>;
	g.document ??= { body: { classList: { add: () => {}, toggle: () => {}, contains: () => false } } };

	const overlayCalls: Call[] = [];
	const viewerCanvas: Record<string, unknown> = {
		width: (PAGE_W / SCALE) * K,
		height: (PAGE_H / SCALE) * K,
		hidden: false,
		pageColour,
		offsetLeft: 0,
		offsetTop: 0,
		clientWidth: PAGE_W,
		clientHeight: PAGE_H,
	};
	const page: Record<string, unknown> = {
		tagName: "DIV",
		className: "page",
		parentElement: null,
		clientWidth: PAGE_W,
		clientHeight: PAGE_H,
		offsetTop: 0,
		offsetLeft: 0,
		clientTop: 0,
		clientLeft: 0,
		getAttribute: (n: string) => (n === "data-page-number" ? "1" : null),
		querySelector: (sel: string) => (sel.startsWith("canvas") ? viewerCanvas : null),
		querySelectorAll: (sel: string) => (sel.startsWith("canvas") ? [viewerCanvas] : []),
		createEl: () => {
			const overlayCtx = recordingCtx(overlayCalls);
			const c: Record<string, unknown> = {
				width: 0,
				height: 0,
				parentElement: page,
				setAttribute: () => {},
				setCssStyles: () => {},
				getContext: () => overlayCtx,
				remove: () => {
					c.parentElement = null;
				},
				addEventListener: () => {},
			};
			return c;
		},
		appendChild: () => {},
		setCssStyles: () => {},
	};
	viewerCanvas.offsetParent = page;
	const scroller = {
		scrollTop: 0,
		scrollLeft: 0,
		querySelectorAll: (sel: string) => (sel === "div.page[data-page-number]" ? [page] : []),
		querySelector: (sel: string) => (sel === 'div.page[data-page-number="1"]' ? page : null),
	};
	const win = {
		devicePixelRatio: 2,
		requestAnimationFrame: () => 0,
		getComputedStyle: (el: unknown) => ({
			position: "relative",
			getPropertyValue: (p: string) => (p === "--scale-factor" && el === page ? String(SCALE) : ""),
		}),
	};
	const root = {
		isConnected: true,
		ownerDocument: { defaultView: win },
		querySelector: (sel: string) => (sel === ".pdf-viewer-container" ? scroller : null),
	};

	const writes: string[] = [];
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.loadData = (): Promise<unknown> => Promise.resolve(raw);
	plugin.saveData = (): Promise<void> => Promise.resolve();
	plugin.settingsTimer = null;
	plugin.settingsDirty = false;
	plugin.settingsWriting = null;
	plugin.settingsWriteAgain = false;
	plugin.saveSettingsNow = (): void => {};
	plugin.store = { useInkFolder: () => {}, load: () => null, schedule: () => {} };
	plugin.applyPaperTo = (): void => {};
	plugin.applyBooxMode = (): void => {};
	plugin.pdfStore = {
		attachHost: () => {},
		strokesOnPage: (_id: string, n: number) => strokes.filter((s) => s.page === n),
		strokes: () => strokes,
		links: () => [],
		inkReady: () => true,
		replaceAll: () => void writes.push("replaceAll"),
		replaceAllLive: () => void writes.push("replaceAllLive"),
		save: () => void writes.push("save"),
	};
	plugin.app = {
		workspace: {
			onLayoutReady: () => {},
			getLeavesOfType: (type: string) =>
				type === "pdf" ? [{ view: { containerEl: root, file: { path: "slides.pdf" } } }] : [],
		},
		vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } },
	};
	plugin.pdfInk = new Map();
	plugin.pdfFiles = new Map();
	plugin.pdfIds = new Map([[root, "doc-1"]]);
	plugin.pdfCalibration = false;
	plugin.resolvePdfId = (): Promise<void> => Promise.resolve();

	await proto.loadSettings.call(plugin);
	proto.syncPdfControllers.call(plugin);
	const controller = (plugin.pdfInk as Map<unknown, PdfInkController>).get(root);
	if (!controller) throw new Error("syncPdfControllers built no controller for the pdf leaf");

	const tab = Object.create(HandwritingSettingTab.prototype) as Rig["tab"] & Record<string, unknown>;
	tab.plugin = plugin;

	const snips: SnipCanvas[] = [];
	let hold = false;
	let pending: (() => void) | null = null;
	let failPaint = false;
	g.createEl = (): unknown => {
		const calls: Call[] = [];
		const ctx = recordingCtx(calls, () => failPaint);
		const c = {
			width: 0,
			height: 0,
			calls,
			getContext: () => ctx,
			toBlob: (cb: (b: Blob | null) => void) => {
				const done = () => cb(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }));
				if (hold) pending = done;
				else done();
			},
		};
		snips.push(c);
		return c;
	};

	const priv = controller as unknown as {
		selected: string[];
		selectionPage: number;
		paint(pageEl: unknown, box: unknown, scale: number, zoomed: boolean): void;
	};
	const box = { pageNumber: 1, leftPx: 0, topPx: 0, widthPx: PAGE_W, heightPx: PAGE_H };
	const paintOverlay = (): string[] => {
		const from = overlayCalls.length;
		priv.paint(page, box, SCALE, true);
		return overlayCalls.slice(from).filter((c) => c.op === "fill" || c.op === "stroke").map((c) => c.color);
	};
	expect(paintOverlay().length, "the live overlay painted no ink").toBeGreaterThan(0);

	return {
		controller,
		tab,
		settings: plugin.settings as Record<string, unknown>,
		strokes,
		viewerCanvas,
		snips,
		writes,
		holdEncode: () => {
			hold = true;
		},
		releaseEncode: () => {
			hold = false;
			const p = pending;
			pending = null;
			p?.();
		},
		encodePending: () => pending !== null,
		failNextPaint: () => {
			failPaint = true;
		},
		selectAll: () => {
			priv.selected = strokes.map((s) => s.id);
			priv.selectionPage = 1;
		},
		paintOverlay,
	};
}

async function snip(r: Rig): Promise<SnipCanvas> {
	const result = await r.controller.snipSelection();
	expect(result.ok, result.ok ? "" : `snip refused: ${result.reason}`).toBe(true);
	const c = r.snips[r.snips.length - 1];
	if (!c) throw new Error("the snip made no canvas");
	return c;
}

beforeEach(() => {
	resetInkTheme();
	vi.spyOn(PdfInkController.prototype, "mount").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	resetInkTheme();
	delete (globalThis as unknown as Record<string, unknown>).createEl;
});

describe("the PDF snip paints its ink for the page the user declares", () => {
	it("white page, default setting: faint pen ink lands readable over the viewer's own page crop", async () => {
		const r = await rig({}, WHITE_PAGE, [strokeOf("faint", FAINT)]);
		expect(r.settings.inkPdfColorMode).toBe("auto");
		expect(contrastOn(FAINT, WHITE_PAGE), "fixture: the ink must start unreadable").toBeLessThan(
			EXPORT_MIN_CONTRAST
		);
		r.selectAll();

		const out = await snip(r);

		const at = out.calls.findIndex((c) => c.op === "drawImage");
		expect(at, "the snip never drew the viewer's page").toBeGreaterThanOrEqual(0);
		const [src, sx, sy, sw, sh, dx, dy] = out.calls[at]!.args as [
			object,
			number,
			number,
			number,
			number,
			number,
			number,
		];
		expect(src).toBe(r.viewerCanvas);
		const bb = r.strokes[0]!.bbox;
		expect(sx).toBeLessThanOrEqual(bb.x * K);
		expect(sy).toBeLessThanOrEqual(bb.y * K);
		expect(sx + sw).toBeGreaterThanOrEqual((bb.x + bb.width) * K);
		expect(sy + sh).toBeGreaterThanOrEqual((bb.y + bb.height) * K);
		expect(sw * sh, "the crop was the whole page, not the selection").toBeLessThan(
			(PAGE_W / SCALE) * K * (PAGE_H / SCALE) * K
		);
		expect([dx, dy]).toEqual([0, 0]);

		const ink = inkColours(out.calls);
		expect(ink.length, "no ink was painted over the page").toBeGreaterThan(0);
		for (const c of ink) {
			expect(contrastOn(c, WHITE_PAGE), `snip painted ${c} on a white page`).toBeGreaterThanOrEqual(
				EXPORT_MIN_CONTRAST
			);
		}
		expect(out.calls.some((c) => c.op === "getImageData"), "the snip read page pixels").toBe(false);
	});

	it("a saved darken or lighten is Automatic here too: the snip paints what it paints for no saved choice", async () => {
		const plain = await rig({}, WHITE_PAGE, [strokeOf("faint", FAINT), strokeOf("black", BLACK)]);
		plain.selectAll();
		const expected = inkColours((await snip(plain)).calls);
		expect(expected.length).toBeGreaterThan(0);
		for (const old of ["darken", "lighten"]) {
			const r = await rig({ inkPdfColorMode: old }, WHITE_PAGE, [strokeOf("faint", FAINT), strokeOf("black", BLACK)]);
			expect(r.settings.inkPdfColorMode, old).toBe("auto");
			r.selectAll();
			expect(inkColours((await snip(r)).calls), old).toEqual(expected);
		}
	});

	it("the setting is read at snip time: a change in the settings tab moves the very next snip", async () => {
		const r = await rig({}, WHITE_PAGE, [strokeOf("faint", FAINT)]);
		r.selectAll();

		const first = inkColours((await snip(r)).calls);
		expect(first.length).toBeGreaterThan(0);
		for (const c of first) expect(contrastOn(c, WHITE_PAGE)).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);

		r.tab.setControlValue("inkPdfColorMode", "keep");
		expect(r.settings.inkPdfColorMode).toBe("keep");
		const second = inkColours((await snip(r)).calls);
		expect(second.length).toBeGreaterThan(0);
		expect(new Set(second), "after switching to keep").toEqual(new Set([FAINT]));

		r.tab.setControlValue("inkPdfColorMode", "auto");
		expect(inkColours((await snip(r)).calls), "after switching back").toEqual(first);
	});

	it("declared, not detected: a dark page snipped under Automatic keeps the white-page answer", async () => {
		const r = await rig({}, DARK_PAGE, [strokeOf("faint", FAINT)]);
		r.selectAll();
		const out = await snip(r);
		const ink = inkColours(out.calls);
		expect(ink.length).toBeGreaterThan(0);
		for (const c of ink) {
			expect(contrastOn(c, WHITE_PAGE)).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
			expect(lum(c)).toBeLessThan(lum(FAINT));
		}
		expect(out.calls.some((c) => c.op === "getImageData")).toBe(false);
	});

	it("Keep original colors: the snip paints the stored colour byte for byte", async () => {
		const r = await rig({ inkPdfColorMode: "keep" }, WHITE_PAGE, [strokeOf("faint", FAINT)]);
		expect(r.settings.inkPdfColorMode).toBe("keep");
		r.selectAll();
		const ink = inkColours((await snip(r)).calls);
		expect(ink.length).toBeGreaterThan(0);
		expect(new Set(ink)).toEqual(new Set([FAINT]));
	});

	it("export readability off: the snip paints the stored colour byte for byte under any page setting", async () => {
		const r = await rig({}, WHITE_PAGE, [strokeOf("faint", FAINT)]);
		r.tab.setControlValue("inkReadableInExports", "keep");
		expect(r.settings.inkReadableInExports).toBe(false);
		r.selectAll();
		for (const mode of ["auto", "keep"]) {
			r.tab.setControlValue("inkPdfColorMode", mode);
			const ink = inkColours((await snip(r)).calls);
			expect(ink.length).toBeGreaterThan(0);
			expect(new Set(ink), `readability off, ${mode}`).toEqual(new Set([FAINT]));
		}
	});

	it("the stored ink and the store are untouched by a readable snip", async () => {
		const r = await rig({}, WHITE_PAGE, [strokeOf("faint", FAINT), strokeOf("black", BLACK)]);
		const before = JSON.stringify(r.strokes);
		r.selectAll();
		const ink = inkColours((await snip(r)).calls);
		expect(ink.length).toBeGreaterThan(0);
		expect(ink).not.toContain(FAINT);
		expect(new Set(ink)).toEqual(new Set([BLACK]));
		expect(JSON.stringify(r.strokes)).toBe(before);
		expect(r.strokes.map((s) => s.color)).toEqual([FAINT, BLACK]);
		expect(r.writes).toEqual([]);
	});
});

describe("the snip's destination ends with its paint", () => {
	it("an overlay repaint while the PNG is still encoding paints the stored colour", async () => {
		const r = await rig({}, WHITE_PAGE, [strokeOf("faint", FAINT)]);
		r.selectAll();
		r.holdEncode();

		const pending = r.controller.snipSelection();
		expect(r.encodePending(), "the snip did not reach its encode").toBe(true);
		const live = r.paintOverlay();
		expect(live.length).toBeGreaterThan(0);
		expect(new Set(live), "a live repaint during the encode took the snip's colours").toEqual(new Set([FAINT]));

		r.releaseEncode();
		const result = await pending;
		expect(result.ok).toBe(true);
		const ink = inkColours(r.snips[r.snips.length - 1]!.calls);
		expect(ink.length).toBeGreaterThan(0);
		for (const c of ink) expect(contrastOn(c, WHITE_PAGE)).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);

		expect(new Set(r.paintOverlay()), "a live repaint after the snip").toEqual(new Set([FAINT]));
	});

	it("a snip whose ink paint throws leaves no destination behind", async () => {
		const r = await rig({}, WHITE_PAGE, [strokeOf("faint", FAINT)]);
		r.selectAll();
		r.failNextPaint();
		await expect(r.controller.snipSelection()).rejects.toThrow("paint failed mid-snip");

		const live = r.paintOverlay();
		expect(live.length).toBeGreaterThan(0);
		expect(new Set(live), "a live repaint after a failed snip took the snip's colours").toEqual(new Set([FAINT]));
	});
});
