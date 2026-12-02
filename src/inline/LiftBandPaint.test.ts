// On an iPad in Infinite Canvas, a band move made by a camera commit, or by its settle measure's write, is painted whole in that task.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Platform } from "obsidian";
import { EditorState, Prec, type SelectionRange, type StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { consumeViewportScroll, InkOverlayPlugin } from "./InkOverlay";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { clearScrollProbe, formatScrollProbe } from "./ScrollProbe";
import { openRepaintRig, type FakeCanvas, type RigHooks } from "./overlayRig.testutil";
import { mountOverlay, type MountedOverlay } from "./mountRig.test.util";

type Fields = Record<string, unknown>;
type Host = "ipad" | "desktop" | "iphone" | "android-tablet" | "ipad-canvas-off";
/** first: the overlay's scroll handler is the first consumer. foreign: another handler is first. none: no settle hold. */
type Hold = "first" | "foreign" | "none";
/** Which listener a scroll event reaches first, or no editor measure on scroll at all. */
type Model = "editor-first" | "overlay-first" | "no-measure-on-scroll";
interface Queued { fn: () => void; src: "overlay" | "editor"; cancelled: boolean }
interface Request { key?: unknown; read: (v: unknown) => unknown; write?: (m: unknown, v: unknown) => void }
interface LiftSpec { host: Host; hold: Hold; model: Model; extentInWrite?: boolean }
interface WriteTask { frame: number; src: string; drawsSinceMove: number }

const HOOKS: RigHooks = { onCommittedDraw: () => {}, onPostDraw: () => {} };
const FLAGS = { isIosApp: Platform.isIosApp, isTablet: Platform.isTablet };
const FRAME_MS = 1000 / 60;
const FRAMES = 12;
const SETTLED_TOP = 700;
const proto = InkOverlayPlugin.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
const mounted: MountedOverlay[] = [];
let lifts = 0;

async function microtasks(): Promise<void> {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

const draws = (c: FakeCanvas): number => c.drawScales.length;
const selfCopies = (cs: FakeCanvas[]): number => cs.reduce((n, c) => n + c.images.filter((s) => s === c.el).length, 0);
const repaintWork = (): string[] => formatScrollProbe().split("\n").filter((l) => / repaint {2}\+/.test(l)).map((l) => / work=(.*?) band=/.exec(l)?.[1] ?? "none");

function setHost(host: Host): void {
	Platform.isIosApp = host === "ipad" || host === "iphone" || host === "ipad-canvas-off";
	Platform.isTablet = host === "ipad" || host === "android-tablet" || host === "ipad-canvas-off";
}

/** CodeMirror's measure scheduling: one frame per request batch, one request per key, a scroll event measures at once. */
function editorModel(view: Fields, queue: Queued[]) {
	const requests: Request[] = [];
	let scheduled: Queued | null = null;
	let measuring = false;
	let target: { range: SelectionRange; request: object } | null = null;
	const api = {
		runs: 0,
		requestMeasure(req?: Request): void {
			if (!scheduled && !measuring) {
				const q: Queued = { fn: () => { scheduled = null; api.measure(); }, src: "editor", cancelled: false };
				scheduled = q;
				queue.push(q);
			}
			if (!req || requests.includes(req)) return;
			if (req.key != null) {
				const i = requests.findIndex((r) => r.key === req.key);
				if (i >= 0) { requests[i] = req; return; }
			}
			requests.push(req);
		},
		measure(): void {
			if (scheduled) { scheduled.cancelled = true; scheduled = null; }
			measuring = true;
			try {
				for (let i = 0; i <= 5; i++) {
					if (!requests.length && !target) break;
					api.runs++;
					const now = requests.splice(0);
					const read = now.map((r) => r.read(view));
					now.forEach((r, j) => r.write?.(read[j], view));
					if (requests.length) continue;
					if (target) {
						const t = target;
						target = null;
						consumeViewportScroll(view as never, t.range, t.request);
						continue;
					}
					break;
				}
			} finally {
				measuring = false;
			}
		},
		dispatch(spec: { effects?: readonly StateEffect<unknown>[] }): void {
			for (const e of spec.effects ?? []) {
				const v = (e as { value?: unknown }).value as { range?: SelectionRange } | undefined;
				if (v && typeof v === "object" && v.range) target = { range: v.range, request: v };
			}
			api.requestMeasure();
		},
	};
	return api;
}

/** The repaint rig's overlay carried onto a mounted one, so mount's own scroll listener runs, with the commit's layout sinks stubbed. */
async function prepare(spec: LiftSpec, label: string) {
	const r = await openRepaintRig(30, HOOKS, { sized: true, dpr: 2 });
	const o1 = r.overlay;
	Object.assign(o1, { canvasMode: spec.host !== "ipad-canvas-off", predReal: [], predLastTail: [] });
	const m = mountOverlay(`lift-band-${label}.md`);
	mounted.push(m);
	await microtasks();
	r.deliverPaintCallbacks();
	const o = m.o;
	Object.assign(o, o1);
	delete o.handleResize;
	o.mobileTools = null;
	o.noteZoomControls = null;
	o.attachedLayer = o1.attachedLayer;
	const c = r.canvases!;
	const view = o.view as Fields;
	const scroller = view.scrollDOM as { scrollLeft: number; scrollTop: number };
	const win = ((view.dom as Fields).ownerDocument as Fields).defaultView as Fields;
	const queue: Queued[] = [];
	win.requestAnimationFrame = (fn: () => void) => { queue.push({ fn, src: "overlay", cancelled: false }); return queue.length; };
	const editor = editorModel(view, queue);
	view.requestMeasure = editor.requestMeasure;
	view.dispatch = editor.dispatch;
	view.plugin = () => o;
	const consumer = Prec.highest(EditorView.scrollHandler.of(consumeViewportScroll));
	const foreign = Prec.highest(EditorView.scrollHandler.of(() => false));
	view.state = EditorState.create({
		doc: Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n"),
		extensions: spec.hold === "foreign" ? [foreign, EditorView.scrollHandler.of(consumeViewportScroll)] : [consumer],
	});
	view.viewport = { from: 0, to: 2000 };
	Object.assign(view.dom as Fields, { clientWidth: 900, clientHeight: 800 });
	o.prepareViewportLayout = () => true;
	o.viewportLayout = { width: 900, height: 800, columnLocal: null, baseTransform: "none", externalScale: 1, parent: { clientWidth: 900, clientHeight: 800 }, paneWidth: 900, paneHeight: 800 };
	o.applyViewportBox = () => {};
	o.restColumnAgainstCurrentGrant = () => {};
	o.ownLinesPageBoxScrollLeft = (_n: number, _e: number, left: number) => left;
	o.columnMarginDebtScrollLeft = (_e: number, left: number) => left;
	o.columnFitsPane = () => false;
	o.updatePaperSpacing = () => {};
	o.refreshPenCursor = () => {};
	o.traceSettlePaper = () => {};
	o.reanchorPan = function (this: Fields) {
		const h = this.panAnchorHold as Fields | null;
		if (!h) return;
		if (!(this.ownsPanSettle as (x: unknown) => boolean)(h)) {
			if (this.panAnchorHold === h) (this.retirePanSettle as (r: string) => void)("ownership lost before the anchor pan");
			return;
		}
		h.left = scroller.scrollLeft;
		h.top = scroller.scrollTop;
	};
	setHost(spec.host);
	const now = { t: 10_000 };
	vi.spyOn(performance, "now").mockImplementation(() => now.t);
	return { o, c, scroller, queue, editor, now };
}

/** A same-zoom settle to scroll 700, then 12 frames; with extentInWrite the range reaches 700 only in the measure's write. */
async function lift(spec: LiftSpec) {
	const label = `${++lifts}-${spec.host}-${spec.hold}-${spec.model}${spec.extentInWrite ? "-write" : ""}`;
	const { o, c, scroller, queue, editor, now } = await prepare(spec, label);
	let inFrames = false;
	if (spec.extentInWrite) {
		let top = scroller.scrollTop, maxTop = 0;
		Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => top, set: (v: number) => { top = Math.max(0, Math.min(maxTop, v)); } });
		o.updateExtent = () => { if (inFrames) maxTop = 6000; };
	}
	o.pinchPreview = true;
	o.pinchScrollAt = now.t - 8;
	setDiagnosticsEnabled(true);
	clearScrollProbe();
	const bandBefore = { ...(o.band as { top: number; left: number }) };
	const moves: number[] = [];
	const container = o.container as Fields;
	const place = container.setCssStyles as (s: Record<string, string>) => void;
	container.setCssStyles = (s: Record<string, string>) => {
		place(s);
		if (s.top !== undefined || s.left !== undefined) moves.push(draws(c.committed));
	};
	const copies0 = selfCopies([c.committed, c.highlight]);
	const hold = spec.hold === "none" ? null : {
		expansion: { left: 0, top: SETTLED_TOP }, focalX: 400, focalY: 400, targetX: 400, targetY: 400, hostLeft: 0, hostTop: 0,
		columnLocal: null, contentTopLocal: null, fromScale: 1, scrollLeft: 0, scrollTop: 0, toScale: 1,
		generation: (o.viewportGeneration as number) + 1, path: (o.filePath as () => string)(), container: o.container,
		left: scroller.scrollLeft, top: scroller.scrollTop, ready: false, outcome: "pending", attempts: 0, request: null, issuance: [],
	};
	o.previewSettleOwed = true;
	o.pinchPreview = false;
	proto.releaseMeasures!.call(o);
	proto.clearDeferredRepaint!.call(o);
	proto.clearPreviewInkOffset!.call(o);
	o.panAnchorHold = hold;
	o.previewPaperSettling = true;
	let committed = false;
	try {
		committed = proto.commitCameraScale!.call(o, 1, { left: 0, top: SETTLED_TOP }, hold) as boolean;
	} finally {
		o.previewPaperSettling = false;
	}
	o.pinchRasterScale = 1;
	o.previewPaperHandoff = true;
	proto.endPreviewPaper!.call(o, "settle");
	await microtasks();
	const atLift = {
		committed,
		scrollTop: scroller.scrollTop,
		bandMovedPx: (o.band as { top: number }).top - bandBefore.top,
		bandWrites: moves.length,
		pixelsCarried: selfCopies([c.committed, c.highlight]) - copies0,
		paintQueued: o.repaintQueued === true,
		committedDrawsSinceMove: moves.length ? draws(c.committed) - moves.at(-1)! : null,
	};
	inFrames = true;
	let writeTask: WriteTask | null = null;
	const task = async (k: number, src: string, fn: () => void): Promise<void> => {
		const m0 = moves.length;
		fn();
		await microtasks();
		if (writeTask === null && moves.length > m0) writeTask = { frame: k, src, drawsSinceMove: draws(c.committed) - moves.at(-1)! };
	};
	let seen = { left: 0, top: 0 };
	let firstPaintFrame: number | null = null;
	for (let k = 1; k <= FRAMES; k++) {
		now.t += FRAME_MS;
		const draws0 = draws(c.committed);
		if (scroller.scrollLeft !== seen.left || scroller.scrollTop !== seen.top) {
			seen = { left: scroller.scrollLeft, top: scroller.scrollTop };
			if (spec.model === "editor-first") await task(k, "editor scroll", () => editor.measure());
			await task(k, "overlay scroll", () => (o.scrollFn as () => void)());
			if (spec.model === "overlay-first") await task(k, "editor scroll", () => editor.measure());
		}
		for (const q of queue.splice(0)) if (!q.cancelled) await task(k, q.src, q.fn);
		if (firstPaintFrame === null && moves.length && draws(c.committed) > draws0) firstPaintFrame = k;
	}
	setDiagnosticsEnabled(false);
	const out = { ...spec, atLift, writeTask: writeTask as WriteTask | null, firstPaintFrame, wholePaints: repaintWork().filter((w) => w === "all").length, editorRuns: editor.runs };
	console.log(`LIFTBAND ${JSON.stringify(out)}`);
	return out;
}

function expectSettled(out: Awaited<ReturnType<typeof lift>>): void {
	expect(out.atLift.committed, "premise: the lift's commit landed").toBe(true);
	expect(out.atLift.scrollTop, "premise: the commit wrote the settled scroll").toBe(SETTLED_TOP);
	expect(out.atLift.bandWrites, "premise: the lift moved the band").toBeGreaterThan(0);
}

describe("an iPad in Infinite Canvas paints a lift's band move in the lift's own task", () => {
	afterEach(() => {
		Platform.isIosApp = FLAGS.isIosApp;
		Platform.isTablet = FLAGS.isTablet;
		setDiagnosticsEnabled(false);
		clearScrollProbe();
		vi.restoreAllMocks();
		for (const m of mounted.splice(0)) { try { m.destroy(); } catch { /* the carried state is not the mount's */ } }
	});

	for (const hold of ["first", "foreign", "none"] as const) {
		it(`settle hold ${hold}: the committed layer is drawn after the band move, before the lift's task ends`, async () => {
			const out = await lift({ host: "ipad", hold, model: "editor-first" });
			expectSettled(out);
			expect(out.atLift.pixelsCarried, "premise: an iPad copies no canvas onto itself").toBe(0);
			expect(out.atLift.committedDrawsSinceMove, "committed draws since the band move, at the end of the lift's task").toBeGreaterThan(0);
		});
	}

	it("a band move made by the settle measure's write is drawn before that write's task ends", async () => {
		const out = await lift({ host: "ipad", hold: "first", model: "editor-first", extentInWrite: true });
		expect(out.atLift.committed, "premise: the lift's commit landed").toBe(true);
		expect(out.atLift.bandWrites, "premise: the commit itself moved no band (no range yet)").toBe(0);
		expect(out.writeTask?.src, "premise: the editor's measure frame moved the band").toBe("editor");
		expect(out.writeTask?.drawsSinceMove, "committed draws since the write's band move, at the end of its task").toBeGreaterThan(0);
	});

	it("with a hold and with none: one whole paint from the lift through frame 12, in every scroll model", async () => {
		const seen: Record<string, number> = {};
		for (const model of ["editor-first", "overlay-first", "no-measure-on-scroll"] as const) {
			for (const hold of ["first", "none"] as const) {
				const out = await lift({ host: "ipad", hold, model });
				expectSettled(out);
				seen[`${hold} ${model}`] = out.wholePaints;
			}
		}
		expect(seen, "whole paints of the committed layer, lift through frame 12").toEqual({
			"first editor-first": 1, "none editor-first": 1,
			"first overlay-first": 1, "none overlay-first": 1,
			"first no-measure-on-scroll": 1, "none no-measure-on-scroll": 1,
		});
	});

	it("a desktop, an iPhone, an Android tablet and an iPad with Infinite Canvas off read as before", async () => {
		const seen: Record<string, unknown> = {};
		for (const host of ["desktop", "iphone", "android-tablet", "ipad-canvas-off"] as const) {
			const out = await lift({ host, hold: "first", model: "editor-first" });
			expectSettled(out);
			seen[host] = { carried: out.atLift.pixelsCarried, drawsSinceMove: out.atLift.committedDrawsSinceMove, paintQueued: out.atLift.paintQueued, wholePaints: out.wholePaints, firstPaintFrame: out.firstPaintFrame };
		}
		const before = { carried: 2, drawsSinceMove: 1, paintQueued: false, wholePaints: 0, firstPaintFrame: 1 };
		expect(seen, "each host carries its pixels and paints the strips in frame 1, as before").toEqual({
			desktop: before, iphone: before, "android-tablet": before, "ipad-canvas-off": before,
		});
	});
});
