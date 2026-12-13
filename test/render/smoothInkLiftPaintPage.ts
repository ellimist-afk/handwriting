/**
 * Browser half of the smooth-ink paint cell: a pen line through the overlay's real penDown, penRaw and penUp, drawn
 * on a real wet canvas while the pen moves and settled onto a real committed canvas at the lift. Returns pixel counts.
 */
import { DEFAULT_PEN } from "../../src/ink/PenStyle";
import { StrokeBuilder } from "../../src/ink/StrokeBuilder";
import { StrokeIndex } from "../../src/ink/StrokeIndex";
import { drawStroke } from "../../src/ink/StrokeRenderer";
import { WetInkRenderer } from "../../src/ink/WetInkRenderer";
import type { InkStroke } from "../../src/ink/Stroke";
import { InkOverlayPlugin, committedFloorFor, inlineInk, setShapeSnap } from "../../src/inline/InkOverlay";
import { installObsidianDom } from "./obsidianDom";

installObsidianDom();

const W = 800, H = 600;
const path = "smooth-ink-paint.md";
/** A hand-like line: a slow wave with a 0.6 px tremor (the lift cells' line). */
const WAVE: Array<[number, number]> = Array.from({ length: 60 }, (_, i) => [20 + i * 3, 100 + 10 * Math.sin(i / 10) + 0.6 * Math.sin(i * 2.7)]);

let lastFinished: InkStroke[] | null = null;
const finish = StrokeBuilder.prototype.finishReleaseFiltered;
StrokeBuilder.prototype.finishReleaseFiltered = function (this: StrokeBuilder, ...a: Parameters<typeof finish>) {
	const out = finish.apply(this, a);
	lastFinished = structuredClone(out);
	return out;
};

function canvas(): HTMLCanvasElement {
	const el = document.createElement("canvas");
	el.width = W;
	el.height = H;
	return el;
}

function pixels(el: HTMLCanvasElement): Uint8ClampedArray {
	return el.getContext("2d")!.getImageData(0, 0, el.width, el.height).data;
}

/** Pixels with any ink in them. */
function inked(el: HTMLCanvasElement): number {
	const d = pixels(el);
	let n = 0;
	for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++;
	return n;
}

/** Pixels that differ in any channel between two canvases of one size. */
function differ(a: HTMLCanvasElement, b: HTMLCanvasElement): number {
	const x = pixels(a), y = pixels(b);
	let n = 0;
	for (let i = 0; i < x.length; i += 4) {
		if (x[i] !== y[i] || x[i + 1] !== y[i + 1] || x[i + 2] !== y[i + 2] || x[i + 3] !== y[i + 3]) n++;
	}
	return n;
}

export interface PaintResult {
	/** Ink on the wet canvas just before the lift: the raw line was drawn there. */
	wetBeforeLift: number;
	/** Ink on the wet canvas after the lift. */
	wetAfterLift: number;
	/** Ink on the committed canvas after the lift. */
	committedInk: number;
	/** Committed pixels unlike the saved stroke drawn alone. */
	vsSaved: number;
	/** Committed pixels unlike the stroke as drawn, drawn alone. */
	vsDrawn: number;
	/** The saved stroke's points are not the drawn stroke's points. */
	savedMoved: boolean;
	ops: string[];
	/** The camera zoom the line was drawn at. */
	zoom: number;
}

/** Resolves after the next frame has run its callbacks, so a read sees what that frame painted. */
function afterNextFrame(): Promise<void> {
	return new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
}

/** One pen line at `zoom`; the screen points are the same at every zoom, so the clear box must map through it. */
async function run(zoom: number): Promise<PaintResult> {
	setShapeSnap(false);
	inlineInk.applyRemove(path, inlineInk.strokes(path).map((s) => s.id));
	lastFinished = null;
	const wetCanvas = canvas(), committed = canvas(), highlight = canvas();
	const wet = new WetInkRenderer(wetCanvas, false);
	const cam = { x: 0, y: 0, zoom };
	const ops: string[] = [];
	const tail = { clear() {}, clearAll() {}, drawHead() {}, configureInlineBacking() {}, placeInline() {}, restoreFullSurface() {}, prepareLive() {} };
	const v = Object.create(InkOverlayPlugin.prototype) as any;
	Object.assign(v, { mode: "ink", strokePenGesture: true, strokeRawMax: 0, mouseStroke: false, strokeGain: 1,
		builder: null, frameTicking: false, scrollsDuringStroke: 0, scale: zoom, dpr: 1, committedBacking: 1, cssWidth: W, cssHeight: H,
		container: {}, wet, penStyle: { ...DEFAULT_PEN }, highlighterStyle: { ...DEFAULT_PEN }, activeStyle: { ...DEFAULT_PEN }, rawLastMoveT: 0, rawLastMoveX: 0, rawLastMoveY: 0,
		strokeIndex: new StrokeIndex(), indexDirty: true, repaintQueued: false, activeWet: wet, highlightWet: wet,
		highlightWetCanvas: { setCssStyles() {} }, tail, committedCtx: committed.getContext("2d"), highlightCtx: highlight.getContext("2d"),
		damage: { addRect() {}, addAll() {} }, eraserEl: null, frame: { end() {}, cancel() {}, begin() {} },
		viewportPan: { x: 0, y: 0 }, previewInkOffset: 0,
		boundReadout: { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0, dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false, restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false },
		selection: { clear() {}, prune() {}, isEmpty: true }, selectionDeleteKeys: { reset() {} },
		erased: [], erasePieces: new Set(), eraseFrom: [], eraseWhole: false, predReal: [], predLastTail: [],
		camera: { snapshot: cam, screenToWorld: (x: number, y: number) => ({ x: x / zoom, y: y / zoom }) },
		view: { hasFocus: true, dom: { ownerDocument: { defaultView: window } } },
		filePath: () => path, updateHandwritingPageClass() {}, repaintPath() {}, updateExtent() {}, recordCommitDiagnostics() {},
		scheduleRepaint() {}, hidePenCursor() {}, hideEraserCursor() {}, schedulePresentProbe() {}, drawPredictedTail() {},
		syncCamera() {}, recordPenDownState() {}, ensurePenTools() {}, startFrameTicker() {}, probeSample() {},
		backingNow: () => 1, dispatchInk: (op: { type: string }) => ops.push(op.type),
	});
	let t = 0;
	const [x0, y0] = WAVE[0]!;
	v.penDown({ x: x0, y: y0, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons: 1, button: 0 });
	for (const [x, y] of WAVE.slice(1)) {
		t += 8;
		v.penRaw([{ x, y, pressure: 0.5, timestamp: t }], { timeStamp: t });
	}
	const wetBeforeLift = inked(wetCanvas);
	v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
	// Read after the lift's frame has painted, not inside the lift's own task.
	await afterNextFrame();
	// Set by the patched finishReleaseFiltered during penUp; the cast stops the narrowing from the reset above.
	const drawn = (lastFinished as InkStroke[] | null)?.[0];
	const saved = inlineInk.strokes(path).at(-1);
	if (!drawn || !saved) throw new Error(`the lift left no stroke (drawn ${!!drawn}, saved ${!!saved})`);
	const alone = (s: InkStroke): HTMLCanvasElement => {
		const el = canvas();
		drawStroke(el.getContext("2d")!, cam, s, undefined, true, undefined, committedFloorFor(1, 1));
		return el;
	};
	return {
		wetBeforeLift,
		wetAfterLift: inked(wetCanvas),
		committedInk: inked(committed),
		vsSaved: differ(committed, alone(saved)),
		vsDrawn: differ(committed, alone(drawn)),
		savedMoved: JSON.stringify(saved.points.map((p) => [p.x, p.y])) !== JSON.stringify(drawn.points.map((p) => [p.x, p.y])),
		ops,
		zoom,
	};
}

(window as unknown as { smoothInkLiftPaint: { run: typeof run } }).smoothInkLiftPaint = { run };
