// A colour tap in a pen's pop while strokes are selected, on notes and PDFs: the pop's route, the recolour, and what stays as before.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { history, undoDepth } from "@codemirror/commands";
import { MobileTools, type MobileToolsHost } from "./MobileTools";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { InkOverlayPlugin, inkExternallyReloaded, inlineInk } from "./InkOverlay";
import { instances } from "./InkOverlayRegistry";
import * as noteHosts from "./InkOverlayLifecycle";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";
import type { InlineInkHost } from "./InlineInkStore";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import { computeBBox, type InkStroke, type InkTool } from "../ink/Stroke";
import * as pdfHosts from "../pdf/PdfInkTools";
import type { PenSample } from "../input/PointerRouter";
import type { PageBox } from "../pdf/PageMap";
// The PDF pen path reads its pages from the viewer probe; the lift tests give it one page, every other test none.
const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../pdf/PdfViewerProbe", () => ({ probeViewer: () => probe.current, viewerCanvasOf: () => null }));
import { PdfInkController } from "../pdf/PdfInkController";
import { applyOp } from "../pdf/PdfInkHistory";
import { onInkChanged } from "./InkEvents";
import { handlePoints } from "./LassoTransform";
import { applyInkColor, colorsFor, getInkColorHex } from "../ink/InkColor";
import { inkPresetsFor, setInkPresets, type InkPreset } from "../ink/InkPresets";
import {
	addStripSurface,
	getInkSizeMult,
	getInlineLassoMode,
	getInlineTool,
	pickStripColor,
	refreshStripSurfaces,
	setInkSizeMult,
	setInlineLassoMode,
	setInlineTool,
} from "./InkOverlayToolState";
import { resetPenToolsForTest } from "./PenToolsMode";
import { penInkEnabled, resetPenInkForTest, setPenInk } from "./PenInk";
import { clearToolPicked } from "./MouseInk";

const PEN_RED = colorsFor("pen")[4]!.hex;
const PEN_GREEN = colorsFor("pen")[6]!.hex;
const HL_PINK = colorsFor("highlighter")[2]!.hex;
const BLACK = "#000000", YELLOW = "#ffd60a";
const PEN_CMD = "handwriting:inline-tool-pen";

type Seam = Pick<MobileToolsHost, "strokeSelected" | "recolourSelected" | "inkGestureLive">;
/** The surface's own selection reads, by the name it exports them under; none means the strip sees base. */
function seamOf(mod: object, name: string, owner: unknown): Seam {
	const make = (mod as Record<string, unknown>)[name];
	return typeof make === "function" ? (make as (o: unknown) => Seam)(owner) : {};
}

interface Surface {
	seam: Seam;
	select(ids: string[]): void;
	selected(): string[];
	hasInkSelection(): boolean;
	colours(): string[];
	widths(): string[];
	depth(): number;
	/** Each live gesture, by name: switch it on, and read it to compare after a tap. */
	lives: Record<string, { on(): void; read(): string }>;
	/** Recolour failures this surface has beyond "nothing changes". */
	fails: Record<string, () => void>;
	/** Select a picture alone, or a text box alone (notes only). */
	selectOnly?(kind: "picture" | "text box"): void;
	/** The recolour's save lands and a poll reads the file. */
	landAndPoll(): Promise<void>;
	/** The recolour call on this pane, with no strip (notes only). */
	recolour?(ids: string[], tool: InkTool, hex: string): boolean;
	/** Hand the pane the strip, so its own refreshStrip reaches it. */
	attach(tools: unknown): void;
	/** The pane's own strip refresh, as the plugin's fan-out calls it. */
	refreshStrip(): void;
	/** Each gesture that lifts into a step: start it for real and leave it live, then lift it. */
	lifts: Record<string, { start(): void; live(): boolean; lift(): void; step: string }>;
	/** The step types the pane has recorded, oldest first. */
	steps(): string[];
}

// ---- notes: the production store, the overlay's call, CodeMirror history ----

let serial = 0;
const notePaths = new Set<string>();

function noteStroke(id: string, tool: InkTool, color: string, x = 10): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 4, y: 45 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool, color, width: tool === "highlighter" ? 18 : 2, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

async function noteSurface(strokes: InkStroke[]): Promise<Surface> {
	const path = `pop-recolour-${++serial}.md`;
	notePaths.add(path);
	const pageId = `pop-recolour-id-${serial}`;
	let disk: PageData = { ...emptyPage(pageId), surface: "inline", strokes };
	const written: PageData[] = [];
	const landed = new Set<PageData>();
	inlineInk.attachHost({
		readPageId: (p: string) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (): Promise<ParseResult> => ({ data: disk, recovered: false }),
		scheduleSidecar(_id: string, snap: PageData) { written.push(snap); },
		sidecarLanded: (snap: PageData) => landed.has(snap),
		sidecarChanged: async () => false,
		prepareExternalAdoption: async () => ({ kind: "prepared", prepared: { pageId, data: disk, reused: false, mtime: 1, stamp: "s" } as never }),
		acceptExternalAdoption() {},
		notify() {},
	} as unknown as InlineInkHost);
	await inlineInk.ensureLoaded(path);
	let state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport()] });
	const overlay = Object.create(InkOverlayPlugin.prototype) as any;
	Object.assign(overlay, {
		filePath: () => path, selection: new SelectionModel(), redrawSelectionUI() {}, scheduleRepaint() {}, repaintPath() {},
		builder: null, dragTotal: null, dragFrom: null, dragIds: [], lassoPts: [], spaceSnapshot: null, spaceLineY: null,
		// What the real lasso grab, move and lift read: the transform test's bare overlay (InkOverlayLassoTransform.test.ts).
		camera: { screenToWorld: (x: number, y: number) => ({ x, y }), snapshot: { x: 0, y: 0, zoom: 1 } },
		scale: 1, cssScale: 1, fontZoom: 1, paintedStrokeCount: 0, repaintQueued: true, lassoActive: false,
		damage: { addRect() {}, addAll() {} }, frontierCache: { invalidate() {} },
		strokesHere: () => inlineInk.strokes(path), showLassoCursor() {}, dropExtentBuild() {}, endLiveGestureForHistory() {},
		lineAnchorsMoved() {}, currentIndexes: () => [], retakeLineAnchors() {}, retirePanSettle() {}, clearSpaceFeedback() {},
		mobileTools: null, snapPreview: null, noteZoomControls: null,
		// A reload's font-frame and attached-text halves; the selection line between them runs for real.
		adoptStoredFontRef() {}, resolveAttachedText() {},
	});
	const ops: string[] = [];
	const dispatch = (input: Transaction | TransactionSpec) => {
		const tr = input instanceof Transaction ? input : state.update(input);
		state = tr.state;
		for (const e of tr.effects) if (e.is(inkEffect)) {
			if (!tr.annotation(inkApplied)) overlay.applyInkOp(e.value);
			ops.push(e.value.type);
		}
	};
	overlay.view = { get state() { return state; }, dispatch };
	// The pane's own subscription (mount): an ink change elsewhere prunes this selection.
	offs.push(onInkChanged((p) => overlay.pruneSelectionOnInkChange(p)));
	const field = (k: string) => ({ read: () => JSON.stringify(overlay[k] ?? null) });
	const at = (p: { x: number; y: number }): PenSample => ({ x: p.x, y: p.y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
	/** A pen-down on the selection at `from` (inside it, or on a handle) and one move: the gesture live, nothing lifted. */
	const grab = (from: () => { x: number; y: number }) => () => {
		const p = from();
		overlay.lassoDown(at(p), "pen");
		overlay.lassoMove([at({ x: p.x + 12, y: p.y + 9 })], false);
	};
	const box = () => overlay.selectionBounds();
	return {
		seam: seamOf(noteHosts, "noteSelectionColour", overlay),
		select: (ids) => overlay.selection.selectExactly(ids),
		selected: () => [...overlay.selection.strokeIds].sort(),
		hasInkSelection: () => !overlay.selection.isEmpty,
		colours: () => inlineInk.strokes(path).map((s) => `${s.id}=${s.color}`),
		widths: () => inlineInk.strokes(path).map((s) => `${s.id}=${s.width}`),
		depth: () => undoDepth(state),
		lives: {
			"a lasso drag": { on: () => { overlay.dragFrom = { x: 1, y: 1 }; overlay.dragTotal = { dx: 6, dy: 2 }; overlay.dragIds = ["p1"]; }, ...field("dragTotal") },
			"a resize": { on: () => { overlay.spaceSnapshot = { kind: "lasso", transform: { gesture: "resize" } }; }, read: () => String(overlay.spaceSnapshot?.transform?.gesture) },
			"a loop being drawn": { on: () => { overlay.lassoPts = [{ x: 1, y: 1 }, { x: 9, y: 9 }]; }, ...field("lassoPts") },
			"a pen-down": { on: () => { overlay.builder = { live: true }; }, ...field("builder") },
		},
		fails: {},
		selectOnly: (kind) => {
			overlay.selection.clear();
			const sets = overlay.selection as unknown as { images: Set<string>; boxes: Set<string> };
			(kind === "picture" ? sets.images : sets.boxes).add(kind === "picture" ? "img-1" : "box-1");
		},
		recolour: (ids, tool, hex) => overlay.recolourInk(ids, tool, hex),
		async landAndPoll() {
			const snap = written.at(-1)!;
			landed.add(snap);
			inlineInk.save(path);
			disk = snap;
			// The poll's two steps (PluginOnloadReload.ts): adopt the file, then every open pane on the note takes it.
			const adoption = await inlineInk.adoptExternal(path, () => true);
			if (adoption.outcome !== "adopted") throw new Error(`precondition: the poll adopted the file, got ${adoption.outcome}`);
			instances.add(overlay);
			try {
				inkExternallyReloaded(path, adoption.changed);
			} finally {
				instances.delete(overlay);
			}
		},
		attach: (tools) => { overlay.mobileTools = tools; },
		refreshStrip: () => overlay.refreshStrip(),
		lifts: {
			"a lasso drag": { start: grab(() => { const b = box(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }), live: () => overlay.dragTotal != null, lift: () => overlay.lassoUp(), step: "move" },
			"a resize": { start: grab(() => handlePoints(box(), 1).se), live: () => overlay.spaceSnapshot?.transform != null, lift: () => overlay.lassoUp(), step: "transform" },
			"a rotate": { start: grab(() => handlePoints(box(), 1).rotate), live: () => overlay.spaceSnapshot?.transform != null, lift: () => overlay.lassoUp(), step: "transform" },
		},
		steps: () => [...ops],
	};
}

// ---- PDFs: the controller's call, its undo ring, a store op path ----

function pdfStroke(id: string, tool: InkTool, color: string, x = 100): InkStroke {
	const points = [0, 30, 60].map((v, i) => ({ x: x + v, y: 200 + i * 2, pressure: 0.5, t: i * 8 }));
	return { id, tool, color, width: tool === "highlighter" ? 18 : 3, points, bbox: computeBBox(points, 9), createdAt: 0, page: 1 };
}

async function pdfSurface(initial: InkStroke[]): Promise<Surface> {
	let ink = initial, synthetic = false;
	let id: string | null = "pdf-id";
	const frames = new Map<number, () => void>();
	let next = 0;
	const win = {
		devicePixelRatio: 1, setTimeout: () => 0, clearTimeout() {},
		requestAnimationFrame: (fn: () => void) => { frames.set(++next, fn); return next; },
		cancelAnimationFrame: (n: number) => frames.delete(n),
	};
	const flush = () => { const due = [...frames.values()]; frames.clear(); due.forEach((fn) => fn()); };
	const controller = new PdfInkController({ querySelector: () => null } as unknown as HTMLElement, win as unknown as Window,
		() => ink, () => id, () => ink, (op) => { ink = applyOp(ink, op); },
		() => {}, () => {}, () => {}, () => synthetic);
	const c = controller as any;
	c.selectionPage = 1;
	const ops: string[] = [];
	const record = c.recordOp.bind(c);
	c.recordOp = (op: { type: string }) => { ops.push(op.type); record(op); };
	const field = (k: string) => ({ read: () => JSON.stringify(c[k] ?? null) });
	const at = (x: number, y: number): PenSample => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
	/** One page at scale 1 under the pen path (CX5ClipboardDuringDrag.test.ts's rig): page points are screen points. */
	const penPath = () => {
		const scroller = { scrollLeft: 0, scrollTop: 0, classList: { add() {}, remove() {} }, querySelector: () => null };
		const page: PageBox = { pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800 };
		probe.current = { scroller, scaleFactor: 1, scaleSource: "test", pages: [{ ...page, hasCanvas: true }] };
		const context = { clearRect() {}, save() {}, restore() {}, setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, strokeRect() {} };
		c.boundScroller = scroller;
		c.wetOn = () => ({ wetCanvas: { getContext: () => context }, wet: { clear() {} } });
		c.cameraFor = () => ({ x: 0, y: 0, zoom: 1 });
	};
	return {
		seam: seamOf(pdfHosts, "pdfSelectionColour", controller),
		select: (ids) => { c.selected = [...ids]; },
		selected: () => [...c.selected].sort(),
		hasInkSelection: () => c.hasSelection,
		colours: () => ink.map((s) => `${s.id}=${s.color}`),
		widths: () => ink.map((s) => `${s.id}=${s.width}`),
		depth: () => c.history.depth.done,
		lives: {
			"a lasso drag": { on: () => { c.dragFrom = { x: 120, y: 200 }; }, ...field("dragFrom") },
			"a loop being drawn": { on: () => { c.lassoPts = [{ x: 1, y: 1 }, { x: 9, y: 9 }]; }, ...field("lassoPts") },
			"a pen-down": { on: () => { c.builder = { live: true }; }, ...field("builder") },
			"an erase": { on: () => { c.erasing = true; }, ...field("erasing") },
		},
		fails: {
			"the PDF still hashing": () => { id = null; },
			"synthetic sources": () => { synthetic = true; },
		},
		async landAndPoll() {
			// The file read back as a fresh list, then the repaint every sync and other-pane commit runs.
			ink = structuredClone(ink);
			c.refresh();
			flush();
		},
		attach: (tools) => { c.tools = tools; },
		refreshStrip: () => c.refreshStrip(),
		lifts: {
			"a lasso drag": {
				start: () => { penPath(); c.penDown(at(130, 202)); c.penRaw([at(142, 211)]); flush(); },
				live: () => c.dragFrom != null,
				lift: () => { c.penUp({ type: "pointerup" } as PointerEvent); flush(); },
				step: "move",
			},
		},
		steps: () => [...ops],
	};
}

// ---- the real strip over a host whose tool state is the plugin's own ----

let presets: InkPreset[] = [];
/** Listeners a test registered (the pane's ink-change prune, a strip in the plugin's fan-out), dropped after it. */
const offs: Array<() => unknown> = [];

function strip(surface: Surface | null, over: Partial<MobileToolsHost> = {}) {
	const doc = new FakeDoc();
	const pane = new FakeEl("div", doc);
	const calls = { exec: [] as string[], pickColor: [] as string[], applyPreset: [] as string[], toast: [] as string[],
		star: [] as string[], size: [] as string[], forget: [] as string[] };
	const host: MobileToolsHost = {
		exec: (cmd) => { calls.exec.push(cmd); },
		activeTool: () => getInlineTool(),
		setPlacement: () => {},
		eraserOn: () => false,
		eraserWholeStroke: () => false,
		setEraserWholeStroke: () => {},
		lassoOn: () => getInlineLassoMode(),
		spaceOn: () => false,
		panOn: () => false,
		toolColor: (t) => getInkColorHex(t as InkTool),
		eraserRadiusPx: () => 10,
		setEraserRadiusPx: () => {},
		inkSizeMult: (t) => getInkSizeMult(t as InkTool),
		setInkSizeMult: (t, m) => { calls.size.push(t); setInkSizeMult(t as InkTool, m); },
		canUndo: () => false,
		canRedo: () => false,
		canPasteInk: () => false,
		mouseInkOn: () => true,
		armMouseInkQuietly: () => {},
		disarmMouseInkQuietly: () => {},
		toast: (m) => { calls.toast.push(m); },
		recordingOn: () => false,
		hasInkSelection: () => surface?.hasInkSelection() ?? false,
		paletteFor: (t) => colorsFor(t as InkTool),
		pickColor: (name, hex) => { calls.pickColor.push(hex); pickStripColor(name, hex); },
		presetsFor: (t) => inkPresetsFor(t as InkTool),
		// The base apply as the plugin wires it: the nib picked up, colour and size worn.
		applyPreset: (t, i) => {
			calls.applyPreset.push(`${t}:${i}`);
			const p = inkPresetsFor(t as InkTool)[i]!;
			setInlineLassoMode(false);
			setInlineTool(t as InkTool);
			applyInkColor(t as InkTool, p.hex);
			setInkSizeMult(t as InkTool, p.size);
		},
		starPreset: (t) => { calls.star.push(t); },
		forgetPreset: (t, i) => {
			calls.forget.push(`${t}:${i}`);
			const gone = inkPresetsFor(t as InkTool)[i];
			presets = presets.filter((p) => p !== gone);
			setInkPresets(presets);
		},
		setEditorFocus: () => {},
		penInksHere: () => penInkEnabled(),
		hasTouch: () => false,
		...(surface?.seam ?? {}),
		...over,
	};
	const tools = new MobileTools(pane as unknown as HTMLElement, host) as any;
	doc.flushFrames();
	const button = (label: string): FakeEl => {
		const all = pane.querySelectorAll("button");
		const named = (k: FakeEl) => k.dataset.tipLabel ?? k.getAttribute("aria-label") ?? "";
		// The nibs' labels carry the pen's colour ("Pen: black").
		const b = all.find((k) => named(k) === label || named(k).startsWith(`${label}: `));
		if (!b) throw new Error(`no ${label} button among: ${all.map((k) => k.dataset.tipLabel ?? k.getAttribute("aria-label")).join(", ")}`);
		return b;
	};
	const slider = (nib: "pen" | "highlighter") => (nib === "pen" ? tools.penSlider : tools.hlSlider);
	const kids = (el: FakeEl, cls: string): FakeEl[] => el.children.filter((k) => k.classes.has(cls));
	return {
		tools, doc, calls,
		tap(label: string, pointerType = "touch") {
			const b = button(label);
			b.fire("pointerdown", { pointerType });
			b.fire("click", { pointerType });
			doc.flushFrames();
		},
		hover(label: string, pointerType: string) {
			button(label).fire("pointerenter", { pointerType });
			doc.flushFrames();
		},
		leave(label: string, pointerType: string) {
			button(label).fire("pointerleave", { pointerType });
		},
		lit: (label: string) => button(label).classes.has("is-active"),
		showing: (nib: "pen" | "highlighter") => slider(nib).pop.classes.has("is-showing") as boolean,
		open: () => tools.openInkSlider as string | null,
		swatches: (nib: "pen" | "highlighter") => kids(slider(nib).colors, "handwriting-color-swatch"),
		swatch(nib: "pen" | "highlighter", hex: string) {
			const i = colorsFor(nib).findIndex((c) => c.hex === hex);
			const sw = kids(slider(nib).colors, "handwriting-color-swatch")[i];
			if (!sw) throw new Error(`no ${hex} swatch: the ${nib} pop was never painted`);
			sw.fire("click");
			doc.flushFrames();
		},
		chips: (nib: "pen" | "highlighter") => kids(slider(nib).presets, "handwriting-preset-chip"),
		chip(nib: "pen" | "highlighter", i: number) {
			const c = kids(slider(nib).presets, "handwriting-preset-chip")[i]!;
			c.fire("pointerdown");
			c.fire("pointerup");
			c.fire("click");
			doc.flushFrames();
		},
		star(nib: "pen" | "highlighter") {
			const s = kids(slider(nib).presets, "handwriting-preset-star")[0]!;
			s.fire("pointerdown");
			s.fire("click");
			doc.flushFrames();
		},
		size(nib: "pen" | "highlighter", px: number) {
			const input = slider(nib).input as FakeEl & { value: string };
			input.value = String(px);
			input.fire("input");
			doc.flushFrames();
		},
		refresh() { tools.refresh(); doc.flushFrames(); },
	};
}

/** The pen and highlighter as the user holds them, to show a tap changed neither. */
const pens = () => ({ pen: getInkColorHex("pen"), hl: getInkColorHex("highlighter"), penSize: getInkSizeMult("pen"), hlSize: getInkSizeMult("highlighter") });

const held = { penColor: "", hlColor: "", penSize: 1, hlSize: 1 };
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetPenToolsForTest();
	resetPenInkForTest();
	clearToolPicked();
	setInlineLassoMode(false);
	setInlineTool("pen");
	held.penColor = getInkColorHex("pen");
	held.hlColor = getInkColorHex("highlighter");
	held.penSize = getInkSizeMult("pen");
	held.hlSize = getInkSizeMult("highlighter");
	applyInkColor("pen", BLACK);
	applyInkColor("highlighter", YELLOW);
	presets = [
		{ tool: "pen", hex: PEN_RED, name: "red", size: 2 },
		{ tool: "pen", hex: PEN_GREEN, name: "green", size: 0.5 },
		{ tool: "highlighter", hex: HL_PINK, name: "pink", size: 1.5 },
	];
	setInkPresets(presets);
});
afterEach(() => {
	vi.useRealTimers();
	for (const p of notePaths) inlineInk.handleDelete(p);
	notePaths.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	setInlineLassoMode(false);
	setInlineTool("pen");
	applyInkColor("pen", held.penColor);
	applyInkColor("highlighter", held.hlColor);
	setInkSizeMult("pen", held.penSize);
	setInkSizeMult("highlighter", held.hlSize);
	setInkPresets([]);
	setPenInk(true);
	for (const off of offs.splice(0)) off();
	probe.current = null;
	vi.unstubAllGlobals();
});

/** The live gestures each surface has, by name, so `it.each` can list them before a surface is built. */
const SURFACE_LIVES: Record<string, string[]> = {
	notes: ["a lasso drag", "a resize", "a loop being drawn", "a pen-down"],
	PDFs: ["a lasso drag", "a loop being drawn", "a pen-down", "an erase"],
};
/** The real gestures each surface lifts into a step, by name, as `Surface.lifts` builds them. */
const SURFACE_LIFTS: Record<string, string[]> = {
	notes: ["a lasso drag", "a resize", "a rotate"],
	PDFs: ["a lasso drag"],
};

type Make = (strokes: InkStroke[]) => Promise<Surface>;
const SURFACES: Array<[string, Make, typeof noteStroke]> = [
	["notes", noteSurface, noteStroke],
	["PDFs", pdfSurface, pdfStroke],
];

describe.each(SURFACES)("on %s, a colour tap in a pen's pop with strokes selected", (surfaceName, make, stroke) => {
	const page = () => [stroke("p1", "pen", BLACK, 10), stroke("p2", "pen", BLACK, 200), stroke("h1", "highlighter", YELLOW, 400)];
	/** Lasso on, p1 and h1 selected, nominal pen. */
	async function lassoed(over: Partial<MobileToolsHost> = {}) {
		const s = await make(page());
		setInlineLassoMode(true);
		s.select(["p1", "h1"]);
		return { s, t: strip(s, over) };
	}

	describe("a tap on Pen or Highlighter opens that pen's pop", () => {
		for (const ptr of ["touch", "mouse", "pen"]) {
			it(`a ${ptr} tap on Pen: the pop shows, no command runs, the lasso, the selection and the tool stay`, async () => {
				const { s, t } = await lassoed();
				t.tap("Pen", ptr);
				expect(t.showing("pen")).toBe(true);
				expect(t.calls.exec).toEqual([]);
				expect(getInlineLassoMode()).toBe(true);
				expect(s.selected()).toEqual(["h1", "p1"]);
				expect(getInlineTool()).toBe("pen");
			});
		}
		it("a pen or mouse hover on Pen or Highlighter opens nothing", async () => {
			const { t } = await lassoed();
			for (const ptr of ["pen", "mouse"]) for (const label of ["Pen", "Highlighter"]) t.hover(label, ptr);
			expect(t.open()).toBeNull();
			expect([t.showing("pen"), t.showing("highlighter")]).toEqual([false, false]);
		});
	});

	describe("a swatch tap recolours the selected strokes of the pop's kind", () => {
		it("one step; the pop, the selection, the lasso and the pen stay; the ring stays on the pen's colour; nothing is said", async () => {
			const { s, t } = await lassoed();
			const depth = s.depth();
			const before = pens();
			t.tap("Pen");
			t.swatch("pen", PEN_RED);
			expect(s.colours()).toEqual([`p1=${PEN_RED}`, `p2=${BLACK}`, `h1=${YELLOW}`]);
			expect(s.depth()).toBe(depth + 1);
			expect(t.showing("pen")).toBe(true);
			expect(s.selected()).toEqual(["h1", "p1"]);
			expect(getInlineLassoMode()).toBe(true);
			expect(pens()).toEqual(before);
			expect(t.calls.pickColor).toEqual([]);
			expect(t.calls.toast).toEqual([]);
			const ringed = t.swatches("pen").findIndex((sw) => sw.classes.has("is-current"));
			expect(colorsFor("pen")[ringed]!.hex).toBe(BLACK);
		});
	});

	describe("the pen buttons with a pop open", () => {
		it("that button again runs the pen's command, as before", async () => {
			const { t } = await lassoed();
			t.tap("Pen");
			expect(t.calls.exec).toEqual([]);
			t.tap("Pen");
			expect(t.calls.exec).toEqual([PEN_CMD]);
		});
		it("the other pen's button opens its own pop, the selection kept, and back", async () => {
			const { s, t } = await lassoed();
			t.tap("Pen");
			t.tap("Highlighter");
			expect([t.showing("pen"), t.showing("highlighter")]).toEqual([false, true]);
			t.tap("Pen");
			expect([t.showing("pen"), t.showing("highlighter")]).toEqual([true, false]);
			expect(t.calls.exec).toEqual([]);
			expect(s.selected()).toEqual(["h1", "p1"]);
		});
		it("a Pen pop opened before the lasso, then the lasso on by its command and ink selected: that button runs the pen's command, as before", async () => {
			const s = await make(page());
			const t = strip(s);
			t.tap("Pen");
			expect(t.showing("pen"), "precondition: the lit Pen's tap opened its pop").toBe(true);
			setInlineLassoMode(true);
			s.select(["p1", "h1"]);
			t.refresh();
			expect(t.showing("pen"), "precondition: the pop still shows over the selection").toBe(true);
			t.tap("Pen");
			expect(t.calls.exec).toEqual([PEN_CMD]);
		});
		it("the Highlighter in hand, the Pen pop remembered but not showing: a Pen tap opens it and runs nothing", async () => {
			const s = await make(page());
			const t = strip(s);
			t.tap("Pen");
			setInlineTool("highlighter");
			setInlineLassoMode(true);
			s.select(["p1", "h1"]);
			t.refresh();
			expect(t.tools.openInkSlider, "precondition: the Pen pop is remembered").toBe("pen");
			expect(t.showing("pen"), "precondition: it does not show").toBe(false);
			t.tap("Pen");
			expect(t.showing("pen")).toBe(true);
			expect(t.calls.exec).toEqual([]);
			expect(getInlineLassoMode()).toBe(true);
			expect(s.selected()).toEqual(["h1", "p1"]);
			expect(getInlineTool()).toBe("highlighter");
		});
	});

	describe("a pop whose kind is not the tool in hand", () => {
		it("nominal pen, the Highlighter pop: its own palette and ring; a swatch changes only highlighter strokes; slider and star are the highlighter's", async () => {
			const { s, t } = await lassoed();
			t.tap("Highlighter");
			expect(t.showing("highlighter")).toBe(true);
			expect(t.swatches("highlighter").map((sw) => sw.style.backgroundColor)).toEqual(colorsFor("highlighter").map((c) => c.hex));
			const ringed = t.swatches("highlighter").findIndex((sw) => sw.classes.has("is-current"));
			expect(colorsFor("highlighter")[ringed]!.hex).toBe(YELLOW);
			t.swatch("highlighter", HL_PINK);
			expect(s.colours()).toEqual([`p1=${BLACK}`, `p2=${BLACK}`, `h1=${HL_PINK}`]);
			expect([getInkColorHex("pen"), getInkColorHex("highlighter")]).toEqual([BLACK, YELLOW]);
			t.size("highlighter", 30);
			expect(t.calls.size).toEqual(["highlighter"]);
			t.star("highlighter");
			expect(t.calls.star).toEqual(["highlighter"]);
		});
		it("nominal highlighter, the Pen pop: a swatch changes only pen strokes, neither pen's colour moves", async () => {
			const { s, t } = await lassoed();
			// Picking a nib puts the lasso down, so the lasso goes back on after it.
			setInlineTool("highlighter");
			setInlineLassoMode(true);
			t.refresh();
			t.tap("Pen");
			expect(t.showing("pen")).toBe(true);
			t.swatch("pen", PEN_GREEN);
			expect(s.colours()).toEqual([`p1=${PEN_GREEN}`, `p2=${BLACK}`, `h1=${YELLOW}`]);
			expect([getInkColorHex("pen"), getInkColorHex("highlighter")]).toEqual([BLACK, YELLOW]);
			expect(getInlineTool()).toBe("highlighter");
		});
	});

	describe("a tap that recolours nothing never falls back to the pen", () => {
		async function nothingChanges(s: Surface, t: ReturnType<typeof strip>, act: () => void) {
			const colours = s.colours(), depth = s.depth(), sel = s.selected(), before = pens();
			act();
			expect(s.colours()).toEqual(colours);
			expect(s.depth()).toBe(depth);
			expect(s.selected()).toEqual(sel);
			expect(getInlineLassoMode()).toBe(true);
			expect(pens()).toEqual(before);
			expect(t.calls.pickColor).toEqual([]);
			expect(t.calls.applyPreset).toEqual([]);
			expect(t.calls.toast).toEqual([]);
		}
		it("only pen strokes selected: the Highlighter pop's swatch, then its favourite", async () => {
			const s = await make(page());
			setInlineLassoMode(true);
			s.select(["p1"]);
			const t = strip(s);
			await nothingChanges(s, t, () => {
				t.tap("Highlighter");
				t.swatch("highlighter", HL_PINK);
				t.chip("highlighter", 0);
			});
		});
		it("every selected pen stroke already the tapped colour", async () => {
			const s = await make([stroke("p1", "pen", PEN_RED, 10), stroke("h1", "highlighter", YELLOW, 400)]);
			setInlineLassoMode(true);
			s.select(["p1"]);
			const t = strip(s);
			await nothingChanges(s, t, () => {
				t.tap("Pen");
				t.swatch("pen", PEN_RED);
				t.chip("pen", 0);
			});
		});
		if (surfaceName === "PDFs") {
			for (const fail of ["the PDF still hashing", "synthetic sources"]) {
				it(`${fail}`, async () => {
					const { s, t } = await lassoed();
					s.fails[fail]!();
					await nothingChanges(s, t, () => {
						t.tap("Pen");
						t.swatch("pen", PEN_RED);
						t.chip("pen", 0);
					});
				});
			}
		}
	});

	describe("mid-gesture a tap changes nothing and leaves the gesture live", () => {
		it.each(SURFACE_LIVES[surfaceName]!)("%s", async (live) => {
			const { s, t } = await lassoed();
			t.tap("Pen");
			s.lives[live]!.on();
			const read = s.lives[live]!.read();
			const colours = s.colours(), depth = s.depth(), before = pens();
			t.swatch("pen", PEN_RED);
			t.chip("pen", 1);
			expect(s.colours()).toEqual(colours);
			expect(s.depth()).toBe(depth);
			expect(s.lives[live]!.read()).toBe(read);
			expect(pens()).toEqual(before);
			expect(t.calls.pickColor).toEqual([]);
			expect(t.calls.applyPreset).toEqual([]);
		});
	});

	describe("a finger's taps while the pen holds a real gesture, then the lift: that gesture's one step and no recolour step", () => {
		it.each(SURFACE_LIFTS[surfaceName]!)("%s", async (name) => {
			const { s, t } = await lassoed();
			const g = s.lifts[name]!;
			const colours = s.colours(), depth = s.depth(), before = pens(), steps = s.steps().length;
			g.start();
			expect(g.live(), "precondition: the pen's gesture is live").toBe(true);
			t.tap("Pen", "touch");
			expect(t.showing("pen"), "precondition: the finger's tap opened the pop").toBe(true);
			t.swatch("pen", PEN_RED);
			t.chip("pen", 1);
			expect(g.live(), "the taps leave the gesture live").toBe(true);
			expect(s.steps().length, "the taps record nothing").toBe(steps);
			g.lift();
			expect(s.steps().slice(steps)).toEqual([g.step]);
			expect(s.depth()).toBe(depth + 1);
			expect(s.colours()).toEqual(colours);
			expect(pens()).toEqual(before);
		});
	});

	describe("after a swatch's recolour saves and a poll reads the file", () => {
		it("the selection is still held, the colour stands and the pop stays open", async () => {
			const { s, t } = await lassoed();
			s.attach(t.tools);
			offs.push(addStripSurface(() => s.refreshStrip()));
			t.tap("Pen");
			t.swatch("pen", PEN_RED);
			await s.landAndPoll();
			refreshStripSurfaces();
			t.doc.flushFrames();
			expect(s.selected()).toEqual(["h1", "p1"]);
			expect(s.colours()).toEqual([`p1=${PEN_RED}`, `p2=${BLACK}`, `h1=${YELLOW}`]);
			expect(t.showing("pen")).toBe(true);
		});
	});

	describe("the pop closes on every road that ends the lasso or the selection", () => {
		it("the lasso put down by its command, nominal pen and the Pen pop: closed, and a later selection brings no pop", async () => {
			const { s, t } = await lassoed();
			t.tap("Pen");
			expect(t.showing("pen")).toBe(true);
			setInlineLassoMode(false);
			t.refresh();
			expect(t.showing("pen")).toBe(false);
			expect(t.open()).toBeNull();
			setInlineLassoMode(true);
			s.select(["p1"]);
			t.refresh();
			expect(t.showing("pen")).toBe(false);
		});
		it("the selection emptied by another road (undo, an erase, another pane): closed; a selection by paste brings no pop", async () => {
			const { s, t } = await lassoed();
			t.tap("Highlighter");
			s.select([]);
			t.refresh();
			expect(t.showing("highlighter")).toBe(false);
			expect(t.open()).toBeNull();
			s.select(["h1"]);
			t.refresh();
			expect(t.showing("highlighter")).toBe(false);
		});
		it("closing it changes no tool and no selection", async () => {
			const { s, t } = await lassoed();
			t.tap("Pen");
			t.tools.closeInkSliders();
			t.refresh();
			expect(t.showing("pen")).toBe(false);
			expect(getInlineLassoMode()).toBe(true);
			expect(getInlineTool()).toBe("pen");
			expect(s.selected()).toEqual(["h1", "p1"]);
		});
	});

	describe("no lit pens and no hover route", () => {
		it("Pen and Highlighter stay unlit beside a lit Lasso, pop shut and open; a tapped pop outlasts the pointer leaving", async () => {
			const { t } = await lassoed();
			vi.useFakeTimers();
			expect([t.lit("Pen"), t.lit("Highlighter"), t.lit("Lasso")]).toEqual([false, false, true]);
			t.tap("Pen", "pen");
			expect(t.calls.exec).toEqual([]);
			expect([t.lit("Pen"), t.lit("Highlighter"), t.lit("Lasso")]).toEqual([false, false, true]);
			t.leave("Pen", "pen");
			vi.advanceTimersByTime(400);
			t.refresh();
			expect(t.showing("pen")).toBe(true);
		});
	});

	describe("the phone and Keyboard mode", () => {
		it("on a phone a finger's first tap opens the pop; the pen's ink is not switched", async () => {
			const { s, t } = await lassoed({ fingerInkAvailable: () => true, hasTouch: () => true });
			t.tap("Pen", "touch");
			expect(t.showing("pen")).toBe(true);
			expect(t.calls.exec).toEqual([]);
			expect(s.selected()).toEqual(["h1", "p1"]);
		});
		it("in Keyboard mode the tap is as before: the pen's command runs", async () => {
			const { t } = await lassoed({ fingerInkAvailable: () => true, hasTouch: () => true });
			setPenInk(false);
			t.tap("Pen", "touch");
			expect(t.calls.exec).toContain(PEN_CMD);
		});
	});

	describe("a favourite tap recolours to its colour; a hold or right-click only removes", () => {
		it("a plain tap: the favourite's colour on the selected strokes of that kind, its size nowhere, the pop open, the pen as it was", async () => {
			const { s, t } = await lassoed();
			const widths = s.widths(), before = pens(), depth = s.depth();
			t.tap("Pen");
			t.chip("pen", 0);
			expect(s.colours()).toEqual([`p1=${PEN_RED}`, `p2=${BLACK}`, `h1=${YELLOW}`]);
			expect(s.depth()).toBe(depth + 1);
			expect(s.widths()).toEqual(widths);
			expect(pens()).toEqual(before);
			expect(getInlineTool()).toBe("pen");
			expect(t.showing("pen")).toBe(true);
			expect(t.calls.applyPreset).toEqual([]);
			expect(t.calls.toast).toEqual([]);
		});
		it("the stored colour is byte for byte what a new stroke drawn with that favourite carries", async () => {
			const { s, t } = await lassoed();
			t.tap("Pen");
			t.chip("pen", 1);
			const got = s.colours()[0]!.split("=")[1];
			applyInkColor("pen", presets[1]!.hex);
			expect(got).toBe(getInkColorHex("pen"));
		});
		it("a hold removes the favourite; the lift's click on the rebuilt slot recolours nothing", async () => {
			const { s, t } = await lassoed();
			vi.useFakeTimers();
			t.tap("Pen");
			const colours = s.colours(), depth = s.depth();
			const first = t.chips("pen")[0]!;
			first.fire("pointerdown");
			vi.advanceTimersByTime(700);
			t.doc.flushFrames();
			expect(t.calls.forget).toEqual(["pen:0"]);
			t.chips("pen")[0]!.fire("click");
			t.doc.flushFrames();
			expect(s.colours()).toEqual(colours);
			expect(s.depth()).toBe(depth);
			expect(inkPresetsFor("pen").map((p) => p.hex)).toEqual([PEN_GREEN]);
			t.chip("pen", 0);
			expect(s.colours()[0]).toBe(`p1=${PEN_GREEN}`);
			expect(t.showing("pen")).toBe(true);
		});
		it("a right-click removes it and recolours nothing; the next plain tap recolours", async () => {
			const { s, t } = await lassoed();
			t.tap("Pen");
			const colours = s.colours();
			t.chips("pen")[1]!.fire("contextmenu");
			t.doc.flushFrames();
			expect(t.calls.forget).toEqual(["pen:1"]);
			expect(s.colours()).toEqual(colours);
			t.chip("pen", 0);
			expect(s.colours()[0]).toBe(`p1=${PEN_RED}`);
		});
	});

	describe("a selection made with the pen's side button (lasso off)", () => {
		async function sideButton() {
			const s = await make(page());
			s.select(["p1", "h1"]);
			const t = strip(s);
			t.hover("Pen", "pen");
			return { s, t };
		}
		it("a swatch or favourite tap in the pen's pop recolours the selection; the pen's own colour stays", async () => {
			const { s, t } = await sideButton();
			const before = pens();
			expect(t.showing("pen")).toBe(true);
			t.swatch("pen", PEN_RED);
			expect(s.colours()).toEqual([`p1=${PEN_RED}`, `p2=${BLACK}`, `h1=${YELLOW}`]);
			t.chip("pen", 1);
			expect(s.colours()).toEqual([`p1=${PEN_GREEN}`, `p2=${BLACK}`, `h1=${YELLOW}`]);
			expect(pens()).toEqual(before);
			expect(t.calls.pickColor).toEqual([]);
			expect(t.calls.applyPreset).toEqual([]);
			expect(s.selected()).toEqual(["h1", "p1"]);
		});
		it("its button, hover and pop are as before: the pen's tap keeps the pop and runs nothing, the selection stays", async () => {
			const { s, t } = await sideButton();
			expect(t.lit("Pen")).toBe(true);
			t.tap("Pen", "pen");
			expect(t.showing("pen")).toBe(true);
			expect(t.calls.exec).toEqual([]);
			expect(s.selected()).toEqual(["h1", "p1"]);
		});
		it("when the selection ends the pop stays, and a swatch is the pen's colour again", async () => {
			const { s, t } = await sideButton();
			s.select([]);
			t.refresh();
			expect(t.showing("pen")).toBe(true);
			t.swatch("pen", PEN_RED);
			expect(t.calls.pickColor).toEqual([PEN_RED]);
			expect(getInkColorHex("pen")).toBe(PEN_RED);
		});
	});

	describe("as before with nothing selected", () => {
		it("lasso off, nothing selected: a swatch is the pen's colour, a favourite is worn and closes the pop", async () => {
			const s = await make(page());
			const t = strip(s);
			t.hover("Pen", "pen");
			t.swatch("pen", PEN_RED);
			expect(t.calls.pickColor).toEqual([PEN_RED]);
			t.hover("Pen", "pen");
			t.chip("pen", 1);
			expect(t.calls.applyPreset).toEqual(["pen:1"]);
			expect(t.showing("pen")).toBe(false);
			expect(s.colours()).toEqual([`p1=${BLACK}`, `p2=${BLACK}`, `h1=${YELLOW}`]);
		});
		it("lasso on, nothing selected: a Pen tap runs the pen's command", async () => {
			const s = await make(page());
			setInlineLassoMode(true);
			const t = strip(s);
			t.tap("Pen");
			expect(t.calls.exec).toEqual([PEN_CMD]);
		});
		it("a host with no selection reads (slides, the settings preview) keeps every tap as before, ink selected or not", async () => {
			setInlineLassoMode(true);
			const t = strip(null, { hasInkSelection: () => true });
			t.tap("Pen");
			expect(t.calls.exec).toEqual([PEN_CMD]);
		});
	});

	if (surfaceName === "notes") {
		for (const kind of ["picture", "text box"] as const) {
			it(`a ${kind} alone selected is not ink selected: a Pen tap is as with nothing selected, the route opens no pop; a stroke added, the tap opens the pop`, async () => {
				setInlineLassoMode(true);
				const none = strip(await make(page()));
				none.tap("Pen");
				const asBefore = { exec: [...none.calls.exec], open: none.open(), pen: none.showing("pen") };
				const s = await make(page());
				s.selectOnly!(kind);
				expect(s.hasInkSelection()).toBe(true);
				const t = strip(s);
				t.tap("Pen");
				expect({ exec: [...t.calls.exec], open: t.open(), pen: t.showing("pen") }).toEqual(asBefore);
				expect(asBefore.exec).toEqual([PEN_CMD]);
				expect(t.tools.lassoPop ?? null, "the route opened no pop").toBeNull();
				s.select(["p1"]);
				setInlineLassoMode(true);
				t.refresh();
				t.tap("Highlighter");
				expect(t.showing("highlighter")).toBe(true);
				expect(t.calls.exec).toEqual([PEN_CMD]);
			});
		}
		it("after a recolour's save lands and a poll reads the file, the selection is still held", async () => {
			const s = await make(page());
			s.select(["p1", "h1"]);
			expect(s.recolour!(["p1", "h1"], "pen", PEN_RED)).toBe(true);
			await s.landAndPoll();
			expect(s.selected()).toEqual(["h1", "p1"]);
			expect(s.colours()[0]).toBe(`p1=${PEN_RED}`);
		});
	}
});
