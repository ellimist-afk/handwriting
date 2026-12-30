import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeSet, EditorSelection, Text } from "@codemirror/state";
import * as codemirrorView from "@codemirror/view";
import { computeBBox, type InkPoint, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { shownStrokes, type BlockLines } from "./EmbedInkLines";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import type { LineAnchors } from "./LineAnchor";
import { TOUCHPAD_ZOOM_K, WHEEL_ZOOM_K, WHEEL_ZOOM_QUIET_MS, WheelZoomRun } from "./WheelZoom";

const WIDTH = 700, FONT = 16, CHAR = 8, ROW = 24, WINDOW = 900, MARGIN = 1000, PICTURE_PX = 400, BLOCK_PX = 180;

function rowsOf(text: string, width: number): number {
	let rows = 1, used = 0;
	for (const word of text.split(" ")) {
		if (used > 0 && used + 1 + word.length > Math.floor(width / CHAR)) {
			rows++;
			used = 0;
		}
		used += (used > 0 ? 1 : 0) + word.length;
	}
	return rows;
}
const isBlock = (text: string): boolean => text.startsWith("![[Handwriting ");
const tallOf = (text: string, width: number): number => (isBlock(text) ? BLOCK_PX : text.startsWith("![[") ? PICTURE_PX : rowsOf(text, width) * ROW);

class DrawnBlock extends codemirrorView.WidgetType {
	constructor(private readonly told: number) {
		super();
	}
	override get estimatedHeight(): number {
		return this.told;
	}
	toDOM(): HTMLElement {
		throw new Error("no page here");
	}
}

interface Block { from: number; to: number; top: number; bottom: number; height: number }
interface Oracle { setDoc(doc: Text): Oracle; refresh(space: string, row: number, char: number, font: number, chars: number, known: number[]): boolean }
interface HeightMap {
	applyChanges(decorations: readonly unknown[], before: Text, oracle: Oracle, changes: unknown[]): HeightMap;
	updateHeight(oracle: Oracle, offset: number, force: boolean, measured?: unknown): HeightMap;
	lineAt(value: number, by: number, oracle: Oracle, top: number, offset: number): Block;
}
const cm = (codemirrorView as unknown as { __test: {
	HeightMap: { empty(): HeightMap };
	HeightOracle: new (wraps: boolean) => Oracle;
	MeasuredHeights: new (from: number, heights: number[]) => unknown;
	ChangedRange: new (fromA: number, toA: number, fromB: number, toB: number) => unknown;
	clearHeightChangeFlag(): void;
	getHeightChangeFlag(): boolean;
} }).__test;
const BY_POS = 0, BY_HEIGHT = 1;

class Heights {
	private readonly oracle = new cm.HeightOracle(true);
	private map: HeightMap;
	private sized = false;
	private bias = 0;
	private told = -1;
	scrollTop = 0;
	viewport: { from: number; to: number };
	tall = tallOf;
	zoom = 1;
	outer = 1;
	measured = 1;
	rezoomed = false;
	private folded: [number, number] | null = null;

	constructor(public doc: Text, readonly width: number) {
		this.map = this.guessed();
		this.viewport = this.around();
	}
	painted(text: string): number {
		const tall = this.tall(text, this.width);
		return this.outer * (this.zoom === 1 ? tall : text.startsWith("![[") ? tall * this.zoom : ((tall / ROW) * Math.floor(ROW * this.zoom * 64)) / 64);
	}
	get scale(): number {
		return this.zoom * this.outer;
	}
	zoomTo(zoom: number): void {
		this.scrollTop *= zoom / this.zoom;
		this.zoom = zoom;
		this.rezoomed = Math.abs((Math.abs(this.scale - 1) < 0.005 ? 1 : this.scale) - this.measured) > 0.005;
	}
	fold(lines: [number, number] | null): void {
		const [a, b] = (lines ?? this.folded)!, at = new cm.ChangedRange(this.doc.line(a - 1).to, this.doc.line(b).to, this.doc.line(a - 1).to, this.doc.line(b).to);
		this.folded = lines;
		this.map = this.map.applyChanges(this.drawn(), this.doc, this.oracle.setDoc(this.doc), [at]);
	}
	private blocks(): { from: number; to: number }[] {
		return Array.from({ length: this.doc.lines }, (_, i) => this.doc.line(i + 1)).filter((l) => isBlock(l.text));
	}
	private drawn(): unknown[] {
		const f = this.folded, hide = f ? [codemirrorView.Decoration.replace({}).range(this.doc.line(f[0] - 1).to, this.doc.line(f[1]).to)] : [];
		return [codemirrorView.Decoration.set(this.blocks().map((l) => codemirrorView.Decoration.replace({ block: true, widget: new DrawnBlock(this.told) }).range(l.from, l.to))), codemirrorView.Decoration.set(hide)];
	}
	private guessed(): HeightMap {
		return cm.HeightMap.empty().applyChanges(this.drawn(), Text.empty, this.oracle.setDoc(this.doc), [new cm.ChangedRange(0, 0, 0, this.doc.length)]);
	}
	block(pos: number): Block {
		return this.map.lineAt(pos, BY_POS, this.oracle, 0, 0);
	}
	top(n: number): number {
		return this.block(this.doc.line(n).from).top;
	}
	height(n: number): number {
		return this.block(this.doc.line(n).from).height;
	}
	private around(): { from: number; to: number } {
		const over = 0.5 - Math.max(-0.5, Math.min(0.5, this.bias / MARGIN / 2));
		const at = (h: number) => this.map.lineAt(h, BY_HEIGHT, this.oracle, 0, 0);
		return { from: at(this.scrollTop - over * MARGIN).from, to: at(this.scrollTop + WINDOW + (1 - over) * MARGIN).to };
	}
	private fits(): boolean {
		const { from, to } = this.viewport, top = this.block(from).top, bottom = this.block(to).bottom, end = this.scrollTop + WINDOW;
		return (from === 0 || top <= this.scrollTop - Math.max(10, Math.min(-this.bias, 250))) &&
			(to === this.doc.length || bottom >= end + Math.max(10, Math.min(this.bias, 250))) &&
			top > this.scrollTop - 2 * MARGIN && bottom < end + 2 * MARGIN;
	}
	scroll(to: number): void {
		this.bias = to - this.scrollTop;
		this.scrollTop = to;
	}
	get lines(): { from: number; to: number } {
		return { from: this.doc.lineAt(this.viewport.from).number, to: this.doc.lineAt(this.viewport.to).number };
	}
	change(changes: ChangeSet): boolean {
		const before = this.doc, diff: unknown[] = [], { from, to } = this.viewport;
		this.doc = changes.apply(before);
		changes.iterChangedRanges((fromA, toA, fromB, toB) => diff.push(new cm.ChangedRange(fromA, toA, fromB, toB)));
		this.map = this.map.applyChanges(this.drawn(), before, this.oracle.setDoc(this.doc), diff);
		this.viewport = { from: this.doc.lineAt(changes.mapPos(from, -1)).from, to: this.doc.lineAt(changes.mapPos(to, 1)).to };
		const fits = this.fits();
		if (!fits) this.viewport = this.around();
		return !fits;
	}
	tell(px: number): void {
		this.told = px;
		this.map = this.map.applyChanges(this.drawn(), this.doc, this.oracle.setDoc(this.doc), this.blocks().map((l) => new cm.ChangedRange(l.from, l.to, l.from, l.to)));
	}
	pass(anew = false): { height: boolean; viewport: boolean; geometry: boolean } {
		const { from, to } = this.lines, read: number[] = [];
		for (let n = from; n <= to; n++) if (!this.folded || n < this.folded[0] || n > this.folded[1]) read.push(this.painted(this.doc.line(n).text));
		const first = !this.sized;
		if (first || this.rezoomed) this.measured = Math.abs(this.scale - 1) < 0.005 ? 1 : this.scale;
		if (first || this.rezoomed) this.oracle.refresh("break-spaces", ROW * this.scale, CHAR * this.scale, FONT * this.scale, this.width / CHAR, read);
		this.sized = true;
		this.rezoomed = false;
		cm.clearHeightChangeFlag();
		this.map = (first || anew ? this.guessed() : this.map).updateHeight(this.oracle, 0, first || anew, new cm.MeasuredHeights(this.viewport.from, read));
		const height = cm.getHeightChangeFlag(), viewport = !this.fits();
		if (viewport) this.viewport = this.around();
		this.bias = 0;
		return { height, viewport, geometry: height || first || anew };
	}
}

interface Overlay {
	lineAnchors: LineAnchors;
	updateLineAnchors(u: unknown): void;
	lineSignatureMeasured(sig: { width: number; fontPx: number; charWidth: number }): void;
	lineAnchorInkLoaded(path: string): void;
	lineWindowMeasured(): void;
	anchorNewInk(path: string, strokes: InkStroke[]): void;
	retakeLineAnchors(path: string, ids: readonly string[], dys?: readonly number[], was?: (s: InkStroke) => number): void;
}
interface Mark { id: string; tool: "pen" | "highlighter"; line: number; at: number }
interface Note { lines: string[]; marks: Mark[] }
type Place = [line: number | undefined, off: number];

let clock = 0, serial = 0;
const paths = new Set<string>();
beforeEach(() => {
	clock = 10_000;
	vi.spyOn(performance, "now").mockImplementation(() => clock);
	vi.spyOn(console, "error").mockImplementation((...said) => { throw said.find((e) => e instanceof Error) ?? new Error(said.join(" ")); });
});
afterEach(() => {
	for (const p of paths) inlineInk.handleDelete(p);
	paths.clear();
	vi.restoreAllMocks();
});

const middle = (s: InkStroke): number => s.bbox.y + s.bbox.height / 2;
function strokeAt(id: string, tool: "pen" | "highlighter", y: number): InkStroke {
	const width = tool === "pen" ? 2 : 16;
	const points: InkPoint[] = Array.from({ length: 11 }, (_, i) => ({ x: 40 + i * 30, y, pressure: 0.5, t: i * 8 }));
	return { id, tool, color: tool === "pen" ? "#111111" : "#ffd60a", width, points, bbox: computeBBox(points, width * 2), createdAt: 1 };
}

async function open(lines: readonly string[], file: string | null, o: { width?: number; beside?: { path: string }; outer?: number; tall?: Heights["tall"]; rows?: boolean } = {}) {
	const id = `00000000-0000-4000-8000-${String(++serial).padStart(12, "0")}`, path = o.beside?.path ?? `guessed-${serial}.md`, width = o.width ?? WIDTH;
	paths.add(path);
	const heights = new Heights(Text.of([...lines]), width);
	heights.outer = o.outer ?? 1;
	heights.tall = o.tall ?? tallOf;
	let written: string | null = null;
	const write = (page: PageData): void => void (written = serializePage(page));
	if (!o.beside) inlineInk.attachHost({
		readPageId: (p: string) => (p === path ? id : null),
		claimId: async () => ({ pageId: id }),
		loadSidecar: async () => {
			if (file !== null) return parsePage(file.replace(/00000000-0000-4000-8000-\d{12}/g, id), id);
			const page = emptyPage(id);
			page.surface = "inline";
			return { data: page, recovered: false };
		},
		scheduleSidecar: (_id: string, page: PageData) => write(page),
		scheduleSidecarNow: async (_id: string, page: PageData) => write(page),
		notify() {},
	} as never);
	const timers: (() => void)[] = [], wheelEnds: (() => void)[] = [], frames: ((t: number) => void)[] = [], asked = new Set<{ read?(v: unknown): unknown; write?(m: unknown, v: unknown): void }>();
	const win = { setTimeout: (run: () => void, ms?: number) => (ms === WHEEL_ZOOM_QUIET_MS ? wheelEnds : timers).push(run), clearTimeout() {}, requestAnimationFrame: (run: (t: number) => void) => frames.push(run), cancelAnimationFrame() {} };
	const corner = () => ({ left: 0, top: 0 });
	const goBy = (ms: number): void => {
		if (!o.rows) return void (clock += ms);
		for (const end = clock + ms; clock < end;) {
			clock += 16;
			for (const run of frames.splice(0)) run(clock);
		}
	};
	const drawnRows = (): unknown[] => Array.from({ length: heights.lines.to - heights.lines.from + 1 }, (_, i) => {
		const row = heights.lines.from + i, text = heights.doc.line(row).text, kind = isBlock(text) ? "cm-embed-block" : "cm-line", height = heights.painted(text), top = heights.top(row) - heights.scrollTop;
		const images = kind === "cm-line" && text.startsWith("![[") ? [{ complete: height > ROW * heights.scale, naturalHeight: height > ROW * heights.scale ? height : 0 }] : [], found = (what: string) => (what.startsWith("img") ? images : []);
		return {
			row, isConnected: true, nodeType: 1, className: kind, classList: { contains: (c: string) => c === kind }, querySelector: (what: string) => found(what)[0] ?? null, querySelectorAll: found,
			getBoundingClientRect: () => ({ left: 0, right: width, width, top, bottom: top + height, height }),
		};
	});
	const view = {
		get state() { return { doc: heights.doc, facet: () => [], selection: { ranges: cursor < 0 ? [] : [{ from: cursor, to: cursor }] } }; },
		get viewport() { return heights.viewport; },
		get scaleX() { return scaleOf(heights.measured); },
		get scaleY() { return scaleOf(heights.measured); },
		get defaultLineHeight() { return ROW * heights.measured; },
		get defaultCharacterWidth() { return CHAR * heights.measured; },
		inView: true, hasFocus: !o.beside,
		lineBlockAt: (pos: number) => heights.block(pos),
		requestMeasure: (m?: never) => void (m && asked.add(m)),
		dom: { ownerDocument: { defaultView: win, visibilityState: "visible" }, clientWidth: width, clientHeight: WINDOW, getBoundingClientRect: corner, closest: () => null },
		measure: () => measure(heights.rezoomed),
		scrollDOM: Object.assign(new EventTarget(), { scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 0, top: 0, width, height: WINDOW }) }),
		dispatch: () => tell({ transactions: [{ docChanged: false, effects: [{}] }] }),
		contentDOM: { ownerDocument: { activeElement: null }, getBoundingClientRect: () => ({ left: 0, top: 0, right: width, bottom: WINDOW }), get children(): unknown[] { return o.rows ? drawnRows() : []; } },
		posAtDOM: ({ row }: { row: number }) => heights.doc.line(row).from,
	};
	const bare = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>, noop = () => undefined;
	Object.assign(bare, {
		filePath: () => path, view, container: {}, frame: { locked: false, begin: noop, end: noop }, builder: null, router: null, pinchRefScale: null,
		pinchScaleNow: 1, fontZoom: 1, lineAnchorState: null, lineAnchorPassTimer: 0, lineAnchorPassWaits: false, lineDrawnAt: 0,
		lineWindowMeasure: { write: () => overlay.lineWindowMeasured() },
		lineAnchorsMoved: noop, applyColumnHold: noop, requestLineBoxes: noop,
		followRefAt: (pos: number) => ({ x: 0, y: heights.block(pos).top }),
	});
	const overlay = bare as unknown as Overlay, goes = heights.scroll.bind(heights);
	heights.scroll = (to) => { goes(to); view.scrollDOM.dispatchEvent(new Event("scroll")); };
	let cursor = -1;
	const tell = (u: Record<string, unknown>): void => {
		const state = { doc: heights.doc, ...(cursor >= 0 && { selection: { ranges: [{ from: cursor, to: cursor }] } }) };
		overlay.updateLineAnchors({ transactions: [], docChanged: false, selectionSet: false, viewportChanged: false, heightChanged: false, state, startState: state, changes: null, ...u });
	};
	const measure = (anew = false): void => {
		for (let i = 0; i < 6; i++) {
			const c = heights.pass(anew && i === 0);
			if (!c.height && !c.viewport && !c.geometry) break;
			tell({ viewportChanged: c.viewport, heightChanged: c.height, geometryChanged: c.geometry });
		}
		const run = [...asked];
		asked.clear();
		const read = run.map((m) => m.read?.(view));
		run.forEach((m, i) => m.write?.(read[i], view));
	};
	measure();
	overlay.lineSignatureMeasured({ width, fontPx: FONT, charWidth: CHAR });
	await inlineInk.ensureLoaded(path, true);
	overlay.lineAnchorInkLoaded(path);
	const live = (sid: string): InkStroke => {
		const s = inlineInk.strokes(path).find((x) => x.id === sid);
		if (!s) throw new Error(`premise: the note holds ${sid}`);
		return s;
	};
	const topOf = (n: number): number => heights.top(n) / view.scaleY;
	const logged = { late: 0, read: 0 }, anchors = overlay.lineAnchors as unknown as { append(e: { kind: string; since?: number[] }): void; anchorMeasured(...a: unknown[]): number }, append = anchors.append.bind(anchors), pass = anchors.anchorMeasured.bind(anchors);
	anchors.append = (e) => {
		if (e.kind === "measure") logged[e.since ? "late" : "read"]++;
		append(e);
	};
	let passes = 0;
	anchors.anchorMeasured = (...a) => {
		passes++;
		return pass(...a);
	};
	return {
		path, heights, measure, topOf, view, logged,
		zoom(k: number, scaled = false): void {
			heights.zoomTo(k);
			if (scaled) bare.cssScale = heights.scale;
			bare.pinchScaleNow = k;
			clock += 16;
			measure(true);
		},
		hand(k: number, by: Hand = "two fingers", o: { via?: number[]; during?: () => void } = {}): void {
			const from = bare.pinchScaleNow as number, at = { x: 100, y: 80 };
			const own = bare as unknown as { pinch(phase: string, ratio: number, at: { x: number; y: number }): void; wheelZoom(e: unknown): void; beforePenDown(): void };
			Object.assign(bare, {
				mode: "ink", canvasMode: true, camera: { snapshot: { x: 0, y: 0, zoom: 1 } }, container: { setCssStyles: noop }, cssScale: from, pinchRasterScale: from,
				pinchAnchor: null, pinchPending: null, pinchGive: null, pinchRaf: 0, pinchStartPan: { x: 0, y: 0 }, pinchBand: { history: [], lastPan: { x: 0, y: 0 } },
				pinchHiddenCanvases: new Map(), wheelZoomRun: new WheelZoomRun(), wheelZoomTimer: 0, viewportLayout: { width, height: WINDOW, baseTransform: "none" },
				getNoteViewportState: () => ({ busy: false }), prepareViewportLayout: () => true, handleResize: noop, rasterPanNeedsBake: () => false,
				applyViewportBox: (next: number) => heights.zoomTo(next),
				commitCameraScale: (next: number) => {
					bare.pinchScaleNow = next;
					tell({ transactions: [{ docChanged: false, effects: [{}] }] });
					return true;
				},
			});
			frames.length = wheelEnds.length = 0;
			if (by === "two fingers") own.pinch("start", 1, at);
			let last = from;
			for (const next of [...(o.via ?? []), k]) {
				if (by === "two fingers") own.pinch("move", next / from, at);
				else {
					const events = by === "a trackpad" ? 20 : 4, px = -Math.log(next / last) / (by === "a trackpad" ? TOUCHPAD_ZOOM_K : WHEEL_ZOOM_K);
					for (let i = 0; i < events; i++) own.wheelZoom({ ctrlKey: true, metaKey: false, deltaY: px / events, deltaMode: 0, clientX: at.x, clientY: at.y, preventDefault() {}, stopPropagation() {} });
				}
				clock += 16;
				for (const run of frames.splice(0)) run(clock);
				view.requestMeasure();
				last = next;
			}
			expect(heights.zoom, "premise: the preview is at the hand's zoom").toBeCloseTo(k, 6);
			o.during?.();
			if (by === "two fingers") own.pinch("end", 1, at);
			else if (by === "a pen landing on a wheel zoom") own.beforePenDown();
			else {
				clock += WHEEL_ZOOM_QUIET_MS + 10;
				for (const run of wheelEnds.splice(0)) run();
			}
			expect([bare.pinchPreview, bare.measureHold ?? null, heights.rezoomed], "premise: the lift is done and the editor has measured").toEqual([false, null, false]);
		},
		app<T>(ask: (o: App) => T): T {
			delete bare.commitCameraScale;
			Object.assign(bare, {
				mode: "ink", canvasMode: true, container: { setCssStyles: noop }, cssScale: bare.pinchScaleNow, zoomFloor: 0.1, lastPath: path, lastFile: null, scrollExpansion: null,
				viewportGeneration: bare.viewportGeneration ?? 0, viewportLayout: { width, height: WINDOW, columnLocal: null, baseTransform: "none" }, prepareViewportLayout: () => true,
				getNoteViewportState: () => ({ busy: false }), pinchHeld: () => false, panX: () => 0, panY: () => 0, columnFitsPane: () => false, syncBand: () => "none",
				ownLinesPageBoxScrollLeft: (_k: number, _s: number, left: number) => left, columnMarginDebtScrollLeft: (_s: number, left: number) => left,
				panSizer: () => ({}), columnLocalAt: () => null, contentTopLocalAt: () => null, firstSettleConsumer: () => true, ownScrollRange: () => EditorSelection.cursor(0),
				applyViewportBox: (next: number) => heights.zoomTo(next),
			});
			for (const name of ["handleResize", "updateExtent", "reanchorPan", "updatePaperSpacing", "refreshPenCursor", "restorePinchLayers", "clearViewportPan", "setViewportScroll", "restColumnAgainstCurrentGrant", "noteCameraMoved", "scheduleRepaint"]) bare[name] = noop;
			clock += 16;
			const said = ask(bare as unknown as App);
			view.measure();
			return said;
		},
		resize(w: number): void {
			(heights as { width: number }).width = w;
			measure(true);
			overlay.lineSignatureMeasured({ width: w, fontPx: FONT, charWidth: CHAR });
		},
		fold(lines: [number, number] | null): void {
			heights.fold(lines);
			tell({ heightChanged: true, geometryChanged: true, transactions: [{ docChanged: false, effects: [{}] }] });
			measure();
		},
		lasso(ids: readonly string[], dy: number): () => void {
			const was = new Map(ids.map((i) => [i, live(i).bbox.y]));
			inlineInk.moveStrokes(path, ids, 0, dy);
			overlay.retakeLineAnchors(path, ids, undefined, (s) => was.get(s.id)!);
			return () => {
				inlineInk.moveStrokes(path, ids, 0, -dy);
				overlay.retakeLineAnchors(path, ids);
			};
		},
		get measured() { return overlay.lineAnchors.measuredThrough; },
		quiet(): number {
			const before = passes;
			goBy(400);
			for (const run of timers.splice(0)) run();
			return passes - before;
		},
		scrollTo(n: number, jump = false): void {
			for (let i = 0; i < 200; i++) {
				const goal = Math.max(0, heights.top(n) - 200), d = goal - heights.scrollTop;
				if (Math.abs(d) < 1) break;
				heights.scroll(heights.scrollTop + (jump ? d : Math.max(-400, Math.min(400, d))));
				goBy(16);
				measure();
			}
			if (n < heights.lines.from || n > heights.lines.to) throw new Error(`premise: line ${n} is drawn`);
		},
		type(changes: ChangeSet, at = -1): void {
			const startState = { doc: heights.doc };
			const viewportChanged = heights.change(changes);
			cursor = at;
			tell({ docChanged: true, viewportChanged, heightChanged: true, geometryChanged: true, transactions: [{ docChanged: true, effects: [] }], startState, changes });
			measure();
		},
		blocksTold(px: number): void {
			heights.tell(px);
			tell({ heightChanged: true, geometryChanged: true, transactions: [{ docChanged: false, effects: [{}] }] });
			measure();
		},
		draw(s: InkStroke): void {
			overlay.anchorNewInk(path, [s]);
			inlineInk.commitGesture(path, [s]);
		},
		tie: (sid: string): number | undefined => live(sid).lineAnchor?.line,
		place(m: Mark, on = m.line): Place {
			const s = live(m.id), off = middle(s) + overlay.lineAnchors.dyOf(s) - (topOf(on) + m.at);
			return [s.lineAnchor?.line, Math.round(off * 100) / 100 || 0];
		},
		async saved(): Promise<string> {
			for (let i = 0; i < 300; i++) await Promise.resolve();
			if (written === null) throw new Error("premise: the note was saved");
			return written;
		},
	};
}
type Pane = Awaited<ReturnType<typeof open>>;
interface App {
	pinchScaleNow: number; canvasMode: boolean; canvasOffResetPending: boolean; frame: { locked: boolean };
	commitCameraScale(next: number, scroll?: { left: number; top: number }, hold?: object, keepDemand?: boolean, bypassFloor?: boolean): boolean;
	zoomNoteBy(factor: number): boolean; resetNoteZoom(): boolean; fitHandwriting(): string; retryCanvasOffReset(): boolean;
}
type Hand = "two fingers" | "a trackpad" | "ctrl with the wheel" | "a pen landing on a wheel zoom";
const scaleOf = (scale: number): number => (scale === 1 ? 1 : scale * (1 - 1e-8));

async function drawnFile(note: Note, width = WIDTH): Promise<{ file: string; drawn: Map<string, Place> }> {
	const p = await open(note.lines, null, { width }), drawn = new Map<string, Place>();
	for (const m of note.marks) {
		p.scrollTo(m.line);
		p.draw(strokeAt(m.id, m.tool, p.heights.top(m.line) + m.at));
	}
	p.quiet();
	for (const m of note.marks) drawn.set(m.id, p.place(m));
	return { file: await p.saved(), drawn };
}
async function savedBy(p: Pane, n: number): Promise<string> {
	p.scrollTo(n);
	p.draw(strokeAt("later", "pen", p.topOf(n) + 4));
	return p.saved();
}

type Stages = Record<"drawn" | "opened" | "quiet" | "there" | "inFile" | "nextOpen", Place | number | undefined>;
interface Record1 { id: string; lineAnchor: Record<string, unknown> }
const recordsIn = (file: string): Record1[] => (JSON.parse(file) as { strokes: Record1[] }).strokes.filter((s) => s.id !== "later");

async function walk(note: Note, waits: boolean): Promise<Map<string, Stages>> {
	const { file, drawn } = await drawnFile(note), out = new Map<string, Stages>();
	const p = await open(note.lines, file), at = (m: Mark) => out.get(m.id)!;
	for (const m of note.marks) {
		if (m.line <= p.heights.lines.to) throw new Error("premise: the strokes' lines are not drawn at the open");
		out.set(m.id, { drawn: drawn.get(m.id), opened: p.place(m), quiet: undefined, there: undefined, inFile: undefined, nextOpen: undefined });
	}
	if (waits && p.quiet() === 0) throw new Error("premise: the pass ran");
	for (const m of note.marks) at(m).quiet = p.place(m);
	for (const m of note.marks) {
		p.scrollTo(m.line);
		p.quiet();
		at(m).there = p.place(m);
	}
	const next = await savedBy(p, note.marks[0]!.line), q = await open(note.lines, next), records = recordsIn(next);
	for (const m of note.marks) at(m).inFile = records.find((s) => s.id === m.id)!.lineAnchor.line as number;
	for (const m of note.marks) {
		q.scrollTo(m.line);
		q.quiet();
		at(m).nextOpen = q.place(m);
	}
	return out;
}
const stays = (m: Mark): Stages => ({ drawn: [m.line, 0], opened: [m.line, 0], quiet: [m.line, 0], there: [m.line, 0], inFile: m.line, nextOpen: [m.line, 0] });

const PICTURE = 100, WRAPPED = 110;
const LIST: Note = {
	lines: Array.from({ length: 200 }, (_, i) => i + 1 === PICTURE ? "![[whiteboard photo.png]]"
		: i + 1 === WRAPPED ? "The kettle in the lab takes four minutes, which is long enough to write the first half of the plan down, read it once more, ".repeat(2).trim()
			: `Line ${i + 1} of the list, a few words long.`),
	marks: [
		{ id: "marker-picture", tool: "highlighter", line: PICTURE, at: 350 },
		{ id: "pen-picture", tool: "pen", line: PICTURE, at: 350 },
		{ id: "marker-row3", tool: "highlighter", line: WRAPPED, at: 2.5 * ROW },
		{ id: "pen-row3", tool: "pen", line: WRAPPED, at: 2.5 * ROW },
	],
};
const mark = (id: string): Mark => LIST.marks.find((m) => m.id === id)!;
const HOME = LIST.marks.map((m): Place => [m.line, 0]);
const placesOf = (p: Pane, moved = 0): Place[] => LIST.marks.map((m) => {
	p.scrollTo(m.line + moved);
	p.quiet();
	return p.place(m, m.line + moved);
});

describe("a note opened at its top, the editor quiet there, then the window goes down to the ink", () => {
	it.each(["marker-picture", "marker-row3"])("%s: tied to its line and on its words all along", async (id) => {
		expect((await walk(LIST, true)).get(id)).toEqual(stays(mark(id)));
	});

	it.each(["pen-picture", "pen-row3"])("control, %s: tied to its line and on its words all along", async (id) => {
		expect((await walk(LIST, true)).get(id)).toEqual(stays(mark(id)));
	});

	it("control: the window goes down at once, so the lines are measured when the pass runs: every stroke stays", async () => {
		const got = await walk(LIST, false);
		for (const m of LIST.marks) expect(got.get(m.id), m.id).toEqual(stays(m));
	});

	it("premise: the editor guesses both lines shorter than they are once drawn", async () => {
		const p = await open(LIST.lines, null), guess = [p.heights.height(PICTURE), p.heights.height(WRAPPED)];
		expect(guess.every((h, i) => h < [350, 2 * ROW][i]!), JSON.stringify(guess)).toBe(true);
		p.scrollTo(WRAPPED);
		expect([p.heights.height(PICTURE), p.heights.height(WRAPPED)]).toEqual([PICTURE_PX, 3 * ROW]);
	});

	it("read down to its end and back with rests on the way, then saved: the strokes are byte for byte the file's", async () => {
		const { file } = await drawnFile(LIST), p = await open(LIST.lines, file);
		p.quiet();
		for (const n of [40, 80, 120, 160, 200, 160, 120, 80, 40, 1]) {
			p.scrollTo(n);
			p.quiet();
		}
		expect(recordsIn(await savedBy(p, 1)).map((s) => JSON.stringify(s))).toEqual(recordsIn(file).map((s) => JSON.stringify(s)));
	});

	it("in a pane narrower than the ink was drawn in: nothing is tied to a line there, and at its own width again it is on its words", async () => {
		const { file } = await drawnFile(LIST), narrow = await open(LIST.lines, file, { width: 400 });
		expect(narrow.quiet(), "premise: the pass ran").toBeGreaterThan(0);
		expect(LIST.marks.map((m) => narrow.tie(m.id))).toEqual(LIST.marks.map((m) => m.line));
		const p = await open(LIST.lines, await savedBy(narrow, 1));
		p.quiet();
		expect(placesOf(p)).toEqual(HOME);
	});

	it("in a second pane opened beside one that shows the ink: the ink stays tied to its lines and on its words in both", async () => {
		const { file } = await drawnFile(LIST), p = await open(LIST.lines, file);
		expect(placesOf(p), "premise: on its words in the first pane").toEqual(HOME);
		const second = await open(LIST.lines, null, { beside: p });
		expect(second.quiet(), "premise: the second pane's pass ran").toBeGreaterThan(0);
		expect(placesOf(p), "the first pane").toEqual(HOME);
		expect(placesOf(second), "the second pane").toEqual(HOME);
	});

	it("with a line typed at the top before the ink's lines were drawn: the ink stands where it was, each stroke tied to its own words", async () => {
		const { file } = await drawnFile(LIST), p = await open(LIST.lines, file);
		p.type(ChangeSet.of({ from: p.heights.doc.line(3).to, insert: "\nTyped line." }, p.heights.doc.length));
		p.quiet();
		expect(placesOf(p, 1)).toEqual(LIST.marks.map((m) => [m.line + 1, -ROW]));
	});
});

it("below five handwriting blocks whose heights the editor is told once, just after the note opened: on its words, and its strokes byte for byte the file's", async () => {
	const at = [62, 68, 74, 80, 86], lines = LIST.lines.map((t, i) => (at.includes(i + 1) ? `![[Handwriting ${i + 1}.png]]` : t));
	const { file } = await drawnFile({ lines, marks: LIST.marks }), p = await open(lines, file), was = p.heights.top(PICTURE);
	expect(p.heights.lines.to, "premise: no block is drawn at the open").toBeLessThan(at[0]!);
	p.blocksTold(BLOCK_PX);
	expect(p.heights.top(PICTURE), "premise: the blocks' new heights moved the lines below them").toBe(was + at.length * (BLOCK_PX - ROW));
	expect(p.quiet(), "premise: the pass ran").toBeGreaterThan(0);
	expect(placesOf(p)).toEqual(HOME);
	expect(recordsIn(await savedBy(p, 1)).map((s) => JSON.stringify(s))).toEqual(recordsIn(file).map((s) => JSON.stringify(s)));
});

describe("the lines were measured once, then the editor made its guesses again (as it does when the row height it reads changes)", () => {
	async function guessedAgain(file: string, before: (p: Pane) => void = () => undefined): Promise<Pane> {
		const p = await open(LIST.lines, file);
		for (const n of [30, 60, 90, 120]) p.scrollTo(n);
		before(p);
		const through = p.measured;
		p.scrollTo(1);
		before(p);
		p.measure(true);
		p.scrollTo(through + 5, true);
		expect(p.heights.lines.from, "premise: both lines are out of the drawn range").toBeGreaterThan(WRAPPED + 1);
		expect(p.heights.height(WRAPPED), "premise: guessed again").toBeLessThan(2 * ROW);
		expect(p.quiet(), "premise: the pass ran").toBeGreaterThan(0);
		return p;
	}

	it("the pass runs further down: every stroke stays tied to its line and on its words", async () => {
		const p = await guessedAgain((await drawnFile(LIST)).file, (q) => q.quiet());
		expect(LIST.marks.map((m) => p.tie(m.id))).toEqual(LIST.marks.map((m) => m.line));
		expect(placesOf(p)).toEqual(HOME);
	});

	it("a highlight an older build tied to the paragraph above it goes onto its own line at the height it had, not at a guessed one", async () => {
		const on = { id: "marker-under", tool: "highlighter", line: WRAPPED + 1, at: ROW / 2 } as const;
		const { file } = await drawnFile({ lines: LIST.lines, marks: [mark("pen-row3"), on] });
		const p = await guessedAgain(tiedTo(file, on.id, "pen-row3"));
		expect([WRAPPED, on.line], "tied to one of the two lines it touches").toContain(p.tie(on.id));
		p.scrollTo(on.line);
		p.quiet();
		expect(p.place(on)).toEqual([on.line, 0]);
	});
});

function tiedTo(file: string, id: string, like: string): string {
	const page = JSON.parse(file) as { strokes: Record1[] }, of = (sid: string) => page.strokes.find((s) => s.id === sid)!.lineAnchor;
	const { line, top, key, above } = of(like);
	Object.assign(of(id), { line, top, key, above });
	return JSON.stringify(page);
}

describe("a highlight on lines the editor has measured goes with its words, and onto the row it covers, as before", () => {
	it("one an older build tied two lines up, its own line just past the measured ones: never onto a line between, and onto its own once that is measured", async () => {
		const probe = await open(LIST.lines, (await drawnFile(LIST)).file);
		probe.quiet();
		expect(probe.measured, "premise: lines are measured, and the list goes on below them").toBeGreaterThan(20);
		const last = probe.measured, on = { id: "h", tool: "highlighter", line: last + 1, at: ROW / 2 } as const;
		const { file } = await drawnFile({ lines: LIST.lines, marks: [{ id: "up", tool: "pen", line: last - 1, at: ROW / 2 }, on] });
		const p = await open(LIST.lines, tiedTo(file, "h", "up"));
		expect(p.quiet(), "premise: the pass ran").toBeGreaterThan(0);
		expect(p.measured, "premise: the measured lines end right above the highlight's").toBe(last);
		expect([last - 1, on.line]).toContain(p.tie("h"));
		p.scrollTo(on.line);
		p.quiet();
		expect(p.place(on)).toEqual([on.line, 0]);
	});

	it("two rows typed above it: it stands where it was, on the line that is under it now, while a pen line keeps its own", async () => {
		const at = 20, ink: Mark[] = [{ id: "h", tool: "highlighter", line: at, at: ROW / 2 }, { id: "p", tool: "pen", line: at, at: ROW / 2 }];
		const { file } = await drawnFile({ lines: LIST.lines, marks: ink }), p = await open(LIST.lines, file);
		p.quiet();
		p.type(ChangeSet.of({ from: p.heights.doc.line(3).to, insert: "\nTyped line.\nAnother one." }, p.heights.doc.length));
		p.quiet();
		expect(ink.map((m) => p.place(m, at + 2))).toEqual([[at, -2 * ROW], [at + 2, -2 * ROW]]);
	});

	it("a picture above it that loads taller, and its own paragraph wrapped to a row more: it moves with its line and stays tied to it", async () => {
		const lines = [...LIST.lines.slice(0, 5), LIST.lines[PICTURE - 1]!, ...LIST.lines.slice(5, 10), LIST.lines[WRAPPED - 1]!, ...LIST.lines.slice(10, 60)];
		const ink: Mark[] = (["highlighter", "pen"] as const).map((tool) => ({ id: tool, tool, line: 12, at: 2.5 * ROW }));
		const { file } = await drawnFile({ lines, marks: ink }), p = await open(lines, file);
		p.quiet();
		p.heights.tall = (text, width) => tallOf(text, width) + (text === lines[5] ? 120 : text === lines[11] ? ROW : 0);
		p.measure();
		p.quiet();
		expect(p.heights.top(12), "premise: its line is lower").toBe(10 * ROW + PICTURE_PX + 120);
		expect(ink.map((m) => p.place(m))).toEqual([[12, 0], [12, 0]]);
	});
});

describe("plain prose, paragraphs of 2 to 12 rows with a blank line between", () => {
	const WORDS = "the river rises early in spring and the lower fields stay wet for weeks so nobody ploughs there before the second half of april whatever the calendar says".split(" ");
	const lines: string[] = [];
	for (let k = 0; k < 60; k++) lines.push(Array.from({ length: 20 + ((k * 37) % 150) }, (_, i) => WORDS[(i * 7 + k) % WORDS.length]).join(" "), "");

	it("a highlight on the last row of each paragraph not drawn at the open: each stays on its paragraph", async () => {
		const first = (await open(lines, null)).heights.lines.to + 1, marks: Mark[] = [];
		for (let n = first; n <= lines.length; n++) if (lines[n - 1] !== "") marks.push({ id: `p${n}`, tool: "highlighter", line: n, at: tallOf(lines[n - 1]!, WIDTH) - ROW / 2 });
		expect(marks.length, "premise").toBeGreaterThan(40);
		const got = await walk({ lines, marks }, true);
		expect(marks.filter((m) => (got.get(m.id)!.there as Place)[0] !== m.line).map((m) => m.id)).toEqual([]);
	});
});

describe("a zoom changes no highlight's line", () => {
	const THIN = "abcdefghijklmnopqrstuvwxyzabcd", ROWFUL = "paragraphs of thirty rows stand in many notes and a row of them is that long ok";
	const TIGHT: [string, number, string][] = [
		["at 700 px, guessed as tall as at 100 percent", 700, Array(4).fill(THIN).join(" ")], ["at 700 px, guessed a row short", 700, Array(5).fill(THIN).join(" ")],
		["at 900 px, guessed as tall as at 100 percent", 900, Array(6).fill(THIN).join(" ")], ["at 900 px, guessed a row short", 900, Array(7).fill(THIN).join(" ")],
	];
	const [, , SHORT] = TIGHT[1]!, OUT = 0.25, FIRST = 10, DEEP = 450;
	const longNote = (n: number, text: string): string[] => Array.from({ length: 600 }, (_, i) => (i + 1 === n ? text : `Line ${i + 1} of the note.`));
	const lastRow = (n: number, text: string, width = WIDTH): Mark => ({ id: "h", tool: "highlighter", line: n, at: tallOf(text, width) - ROW / 2 });
	async function tight(lines: string[], text: string, m: Mark, width = WIDTH, o: { beside?: { path: string }; outer?: number } = {}): Promise<{ p: Pane; file: string }> {
		const { file } = o.beside ? { file: "" } : await drawnFile({ lines, marks: [m] }, width), p = await open(lines, o.beside ? null : file, { width, ...o });
		p.heights.tall = (t, w) => tallOf(t, w) - (t === text && p.heights.zoom <= OUT ? ROW : 0);
		return { p, file };
	}
	function rounds(p: Pane, m: Mark, on = m.line, scrolls = false): unknown[] {
		const rest = (k: number): void => {
			p.zoom(k);
			p.quiet();
			if (scrolls) for (const n of [200, 1]) {
				p.scrollTo(n);
				p.quiet();
			}
		};
		return [1, 2, 3].map(() => {
			rest(OUT);
			const out = p.tie(m.id);
			rest(1);
			return [out, ...p.place(m, on)];
		});
	}
	const thrice = (line: number, off = 0): unknown[] => [1, 2, 3].map(() => [line, line, off]);
	const THEN: [string, (p: Pane) => void][] = [
		["a letter is typed", (p) => p.type(ChangeSet.of({ from: p.heights.doc.line(3).to, insert: "x" }, p.heights.doc.length))],
		["the page is scrolled to lines not read yet", (p) => p.scrollTo(300)],
	];
	const threeSeconds = (p: Pane): number => Array.from({ length: 8 }, () => p.quiet()).reduce((a, b) => a + b);
	const same = async (p: Pane, file: string): Promise<void> => expect(recordsIn(await savedBy(p, 1)).map((s) => JSON.stringify(s))).toEqual(recordsIn(file).map((s) => JSON.stringify(s)));

	describe("on the last row of a paragraph that has a row less at 25 percent", () => {
		it.each(TIGHT)("%s, in a note never read to its end: out and back three times", async (_, width, text) => {
			const lines = longNote(FIRST, text), m = lastRow(FIRST, text, width), { p, file } = await tight(lines, text, m, width);
			p.quiet();
			expect(rounds(p, m)).toEqual(thrice(FIRST));
			expect(rounds(p, m, FIRST, true), "with a scroll after each rest").toEqual(thrice(FIRST));
			await same(p, file);
		});

		it("in a pane scaled to 125 percent", async () => {
			const lines = longNote(FIRST, SHORT), m = lastRow(FIRST, SHORT), { p } = await tight(lines, SHORT, m, WIDTH, { outer: 1.25 });
			p.quiet();
			expect(rounds(p, m)).toEqual(thrice(FIRST));
		});

		it("after a letter typed at the end of the note, the window up at its top again at once", async () => {
			const lines = longNote(FIRST, SHORT), m = lastRow(FIRST, SHORT), { p } = await tight(lines, SHORT, m);
			p.quiet();
			p.scrollTo(600);
			p.type(ChangeSet.of({ from: p.heights.doc.length, insert: "x" }, p.heights.doc.length));
			p.scrollTo(1);
			expect(rounds(p, m)).toEqual(thrice(FIRST));
		});

		it("the paragraph pasted at 100 percent just before, a highlight on it and one on the line under it", async () => {
			const lines = longNote(1, "Line 1 of the note."), under: Mark = { id: "under", tool: "highlighter", line: FIRST, at: ROW / 2 }, m = lastRow(FIRST, SHORT), { p } = await tight(lines, SHORT, under);
			p.quiet();
			p.type(ChangeSet.of({ from: p.heights.doc.line(FIRST - 1).to, insert: "\n" + SHORT }, p.heights.doc.length));
			p.quiet();
			p.draw(strokeAt("h", "highlighter", p.topOf(FIRST) + m.at));
			const at = p.place(under, FIRST + 1);
			expect([rounds(p, m, FIRST, true), p.place(under, FIRST + 1)]).toEqual([thrice(FIRST), at]);
			expect(p.logged.late, "premise: the pasted paragraph's other height was logged").toBeGreaterThan(0);
		});

		async function pastedOver(rests: boolean, by: "zoom" | "hand" = "zoom"): Promise<number[][]> {
			const [, , text] = TIGHT[0]!, lines = longNote(1, "Line 1 of the note."), low: Mark = { id: "low", tool: "highlighter", line: 60, at: ROW / 2 }, { p } = await tight(lines, text, low);
			p.quiet();
			p.type(ChangeSet.of({ from: p.heights.doc.line(2).to, insert: ("\n" + text).repeat(6) }, p.heights.doc.length));
			p.quiet();
			const marks = [3, 4, 5, 6, 7, 8].map((n): Mark => ({ ...lastRow(n, text), id: `h${n}` })), first = p.heights.doc.line(3);
			for (const m of marks) p.draw(strokeAt(m.id, m.tool, p.topOf(m.line) + m.at));
			p.quiet();
			p.type(ChangeSet.of({ from: first.from, to: first.to, insert: text }, p.heights.doc.length), first.to);
			if (rests) p.quiet();
			return Array.from({ length: 10 }, () => {
				for (const k of [OUT, 1]) {
					p[by](k);
					p.quiet();
				}
				return marks.map((m) => p.place(m)[1]);
			});
		}

		it.each([["", "zoom"], [", with two fingers", "hand"]] as const)("on each of six paragraphs, the first pasted over itself: out and back ten times%s", async (_, by) => {
			expect(await pastedOver(true, by)).toEqual(Array(10).fill([0, 0, 0, 0, 0, 0]));
		});

		it("the same, zoomed before the pass ran: two rows off at most after the first time, and no more after ten", async () => {
			const px = await pastedOver(false);
			expect(px[9]).toEqual(px[0]);
			expect(Math.max(...px[0]!.map(Math.abs))).toBeLessThanOrEqual(2 * ROW);
		});

		it.each([["above", 3], ["below", 30]] as const)("after a letter typed %s it at 100 percent", async (_, n) => {
			const lines = longNote(FIRST, SHORT), m = lastRow(FIRST, SHORT), { p } = await tight(lines, SHORT, m);
			p.quiet();
			p.type(ChangeSet.of({ from: p.heights.doc.line(n).to, insert: "x" }, p.heights.doc.length));
			expect(p.quiet(), "premise: the pass ran").toBeGreaterThan(0);
			expect(rounds(p, m)).toEqual(thrice(FIRST));
		});

		it.each([["the pass ran at 100 percent before", true], ["zoomed out before any pass", false]] as const)("far below the first screen, measured first while zoomed out, %s", async (_, rest) => {
			const lines = longNote(DEEP, SHORT), m = lastRow(DEEP, SHORT), { p, file } = await tight(lines, SHORT, m);
			if (rest) expect(p.quiet(), "premise: the pass ran").toBeGreaterThan(0);
			p.zoom(OUT);
			p.quiet();
			expect(p.measured, "premise: not measured yet").toBeLessThan(DEEP);
			p.scrollTo(DEEP);
			p.quiet();
			expect(p.measured, "premise: measured while zoomed out").toBeGreaterThan(DEEP);
			const out = p.tie(m.id);
			p.zoom(1);
			p.quiet();
			expect([[out, ...p.place(m)], ...rounds(p, m)]).toEqual([[DEEP, DEEP, 0], ...thrice(DEEP)]);
			await same(p, file);
		});

		it("measured first while zoomed out, the window up at the note's top again before 100 percent, then down to it", async () => {
			const lines = longNote(DEEP, SHORT), m = lastRow(DEEP, SHORT), { p } = await tight(lines, SHORT, m);
			p.quiet();
			p.zoom(OUT);
			p.scrollTo(DEEP);
			p.quiet();
			p.scrollTo(1);
			p.quiet();
			const out = p.tie(m.id);
			p.zoom(1);
			p.quiet();
			const back = p.tie(m.id);
			p.scrollTo(DEEP);
			p.quiet();
			expect([out, back, ...p.place(m)]).toEqual([DEEP, DEEP, DEEP, 0]);
		});

		it("in the one of two panes on the note that is zoomed", async () => {
			const lines = longNote(FIRST, SHORT), m = lastRow(FIRST, SHORT), { p } = await tight(lines, SHORT, m), { p: q } = await tight(lines, SHORT, m, WIDTH, { beside: p });
			p.quiet();
			q.quiet();
			expect([rounds(q, m), p.place(m)]).toEqual([thrice(FIRST), [FIRST, 0]]);
		});
	});

	describe("text pasted or typed over older ink, then a zoom by hand and back: the ink stays where it stood", () => {
		const WORDS = "the river rises early in spring and the lower fields stay wet for weeks so nobody ploughs there before the second half of april whatever the calendar says".split(" ");
		const prose = (n: number, i: number): string => Array.from({ length: n }, (_, j) => WORDS[(j * 7 + i) % WORDS.length]).join(" ");
		const TEXTS = {
			"30 paragraphs": Array.from({ length: 30 }, (_, i) => prose(20 + ((i * 37) % 150), i)),
			"5 paragraphs with a row less at 25 percent": Array<string>(5).fill(SHORT),
			"one long paragraph": [prose(600, 3)],
			"a picture": ["![[photo.png]]"],
			"100 paragraphs with a row less at 25 percent": Array<string>(100).fill(SHORT),
		};
		type What = keyof typeof TEXTS;
		const both = (id: string, line: number): Mark[] => (["highlighter", "pen"] as const).map((tool) => ({ id: `${id}-${tool}`, tool, line, at: ROW / 2 }));
		const ABOVE = both("above", 1), OLD = both("old", 5), HOME = OLD.map((m) => 4 * ROW + m.at), MID = [ROW / 2, ROW / 2];
		const places = (p: Pane, line: number, marks = OLD): number[] => {
			p.scrollTo(line);
			p.quiet();
			return marks.map((m) => Math.round(p.place(m, line)[1] + p.topOf(line) + m.at));
		};
		const onWords = (p: Pane, marks: Mark[]): number[] => places(p, marks[0]!.line, marks).map((y) => Math.round(y - p.topOf(marks[0]!.line)));
		const draw = (p: Pane, marks: Mark[]): void => {
			for (const m of marks) {
				p.scrollTo(m.line);
				p.draw(strokeAt(m.id, m.tool, p.topOf(m.line) + m.at));
			}
			p.scrollTo(1);
			p.quiet();
		};
		async function old(o: { beside?: Pane; loaded?: boolean; line2?: string } = {}) {
			const lines = longNote(1, "Line 1 of the note.");
			lines[1] = o.line2 ?? lines[1]!;
			const p = await open(lines, o.beside ? null : (await drawnFile({ lines, marks: [...ABOVE, ...OLD] })).file, { beside: o.beside });
			const load = (loaded = true): void => void (p.heights.tall = (t, w) => (!loaded && t.startsWith("![[") ? ROW : tallOf(t, w) - (t === SHORT && p.heights.zoom <= OUT ? ROW : 0)));
			load(o.loaded);
			p.quiet();
			return { p, load };
		}
		async function pasted(what: What, o: { loaded?: boolean } = {}) {
			const { p, load } = await old(o), N = TEXTS[what].length;
			p.type(ChangeSet.of({ from: p.heights.doc.line(2).to, insert: "\n" + TEXTS[what].join("\n") }, p.heights.doc.length));
			p.quiet();
			return { p, N, load };
		}
		const thrice = (p: Pane, k: number, by?: Hand): void => {
			for (let i = 0; i < 3; i++) for (const z of [k, 1]) {
				p.hand(z, by);
				p.quiet();
			}
		};
		const anew = async (p: Pane): Promise<Pane> => {
			const q = await open(p.heights.doc.toJSON(), await savedBy(p, 1));
			q.quiet();
			return q;
		};

		it.each((Object.keys(TEXTS) as What[]).slice(0, 3).flatMap((what) => [0.25, 0.5, 2].flatMap((k) => [[what, k, "read through first", true], [what, k, "not read", false]] as const)))("%s, to %s, %s: above it, in it and under it, in the note and in the saved file", async (what, k, _, reads) => {
			const { p, N } = await pasted(what), said: Record<string, number[]> = {}, inside = both("in", 3 + Math.floor(N / 2)), late = both("late", 6 + N);
			if (reads) {
				for (let n = 1; n <= 6 + N; n++) p.scrollTo(n);
				draw(p, [...inside, ...late]);
			}
			thrice(p, k);
			said.above = places(p, 1, ABOVE);
			said.under = places(p, 5 + N);
			if (reads) Object.assign(said, { in: onWords(p, inside), late: onWords(p, late) });
			said.file = places(await anew(p), 5 + N);
			expect(said).toEqual({ above: MID, under: HOME, ...(reads && { in: MID, late: MID }), file: HOME });
		});

		it.each(["a trackpad", "ctrl with the wheel", "a pen landing on a wheel zoom"] as const)("30 paragraphs, to 50 percent with %s", async (by) => {
			const { p, N } = await pasted("30 paragraphs");
			for (let n = 1; n <= 5 + N; n++) p.scrollTo(n);
			thrice(p, 0.5, by);
			expect(places(p, 5 + N)).toEqual(HOME);
		});

		const takenOut = (p: Pane, N: number, by: "undone" | "typed over with a letter"): number => {
			const doc = p.heights.doc, undone = by === "undone";
			p.type(ChangeSet.of({ from: undone ? doc.line(2).to : doc.line(3).from, to: doc.line(2 + N).to, insert: undone ? "" : "x" }, doc.length));
			return undone ? 5 : 6;
		};
		const OUTS = (["undone", "typed over with a letter"] as const).flatMap((by) => ([0.25, 0.5, 2] as const).map((k) => [k, by] as const));

		it.each(OUTS)("30 paragraphs, to %s, the pasted text scrolled through, then %s: the ink is back where it stood before the paste", async (k, by) => {
			const { p, N } = await pasted("30 paragraphs");
			for (let n = 1; n <= 5 + N; n++) p.scrollTo(n);
			thrice(p, k);
			for (let n = 1; n <= 5 + N; n++) p.scrollTo(n);
			expect(places(p, takenOut(p, N, by))).toEqual(HOME);
		});

		it.each(OUTS)("30 paragraphs, to %s, then %s at once: highlight and pen are back where they stood before the paste", async (k, by) => {
			const { p, N } = await pasted("30 paragraphs");
			thrice(p, k);
			expect(places(p, takenOut(p, N, by))).toEqual(HOME);
		});

		it("known limit, 100 paragraphs with a row less at 25 percent, the last ones never drawn at 100 percent, to 25 percent and back: highlight and pen under them stand 1464 px lower", async () => {
			const { p, N } = await pasted("100 paragraphs with a row less at 25 percent");
			p.hand(OUT);
			p.quiet();
			p.hand(1);
			p.quiet();
			expect(places(p, 5 + N)).toEqual(HOME.map((y) => y + 1464));
		});

		it.each([0.25, 2])("30 paragraphs in two panes, one zoomed to %s", async (k) => {
			const { p } = await old(), { p: q } = await old({ beside: p });
			q.view.hasFocus = false;
			for (const x of [p, q]) x.type(ChangeSet.of({ from: x.heights.doc.line(2).to, insert: "\n" + TEXTS["30 paragraphs"].join("\n") }, x.heights.doc.length));
			for (const x of [p, q]) x.quiet();
			for (let n = 35; n >= 1; n--) p.scrollTo(n);
			thrice(p, k);
			expect([places(p, 35), places(q, 35)]).toEqual([HOME, HOME]);
		});

		it.each([["Enter, then a whole paragraph", "Line 2 of the note.", "\n" + SHORT, 3], ["the last words of an old paragraph", SHORT.split(" ").slice(0, -1).join(" "), " " + SHORT.split(" ").at(-1)!, 2]] as const)("%s typed letter by letter, to 25 percent: older ink, and ink drawn since", async (_, line2, text, on) => {
			const { p } = await old({ line2 }), under = on + 3, late = both("late", under + 1);
			for (const letter of text) {
				const at = p.heights.doc.line(letter === "\n" ? 2 : on).to;
				p.type(ChangeSet.of({ from: at, insert: letter }, p.heights.doc.length), at + 1);
			}
			expect(p.heights.doc.line(on).text, "premise: typed whole").toBe(SHORT);
			for (let i = 0; i < 5; i++) p.quiet();
			draw(p, late);
			const before = places(p, under);
			thrice(p, OUT);
			expect({ under: places(p, under), late: onWords(p, late), file: places(await anew(p), under) }).toEqual({ under: before, late: MID, file: before });
		});

		it.each([["before the zoom", 0], ["with the zoom's own read", PICTURE_PX - ROW], ["after it, zoomed", PICTURE_PX - ROW], ["back at 100 percent", PICTURE_PX - ROW]] as const)("a picture that loads %s: the ink under it moves %s px", async (when, px) => {
			const { p, load } = await pasted("a picture", { loaded: false }), read = (): void => {
				load();
				p.measure();
				p.quiet();
			};
			if (when === "before the zoom") read();
			p.hand(0.5, "two fingers", { during: when === "with the zoom's own read" ? load : undefined });
			p.quiet();
			if (when === "after it, zoomed") read();
			p.hand(1);
			p.quiet();
			if (when === "back at 100 percent") read();
			expect(places(p, 6)).toEqual(HOME.map((y) => y + px));
		});

		it.each([["a drag, the fingers as far apart at its end", 1, []], ["a drag, the fingers a hair further apart at its end", 1.0004, []], ["a zoom out and back within one gesture", 1, [0.5]]] as const)("%s: under 30 paragraphs, and under a picture that loads during it", async (_, end, via) => {
			const { p, load } = await pasted("a picture", { loaded: false }), { p: q, N } = await pasted("30 paragraphs");
			p.hand(end, "two fingers", { via: [...via], during: load });
			q.hand(end, "two fingers", { via: [...via] });
			for (const x of [p, q]) {
				x.quiet();
				x.hand(1);
			}
			expect([places(p, 6), places(q, 5 + N)]).toEqual([HOME, HOME]);
		});

		describe("the same with a zoom that is not by hand", () => {
			const fit = (p: Pane, k: number): boolean => p.app((o) => o.commitCameraScale(k, { left: 0, top: 0 }, undefined, false, true));
			const button = (p: Pane, k: number): boolean => p.app((o) => o.zoomNoteBy(k / o.pinchScaleNow));
			const canvasOff = (p: Pane): boolean => p.app((o) => {
				Object.assign(o, { canvasMode: false, canvasOffResetPending: true });
				return o.retryCanvasOffReset();
			});
			const resized = (p: Pane, k: number): boolean => {
				let done = false;
				p.hand(k, "two fingers", { during: () => void (done = p.app((o) => o.commitCameraScale(o.pinchScaleNow, undefined, undefined, true))) });
				return done;
			};
			const at100 = (p: Pane): boolean => button(p, 1);
			const ROADS: [string, (p: Pane, k: number) => boolean, (p: Pane) => boolean][] = [
				["Fit, and back with a button", fit, at100], ["Fit, and back with Fit", fit, (p) => fit(p, 1)], ["a button, and back with one", button, at100],
				["a button, and back by switching Infinite canvas off", button, canvasOff], ["a resize while two fingers zoom, and back with a button", resized, at100],
			];
			it.each(ROADS.flatMap(([name, out, back]) => [0.62, 0.25].flatMap((k) => [[name, k, "read through first", true, out, back], [name, k, "not read", false, out, back]] as const)))("30 paragraphs, %s, to %s, %s: in the note and in the saved file", async (_, k, _how, reads, out, back) => {
				const { p, N } = await pasted("30 paragraphs"), said: unknown[] = [];
				if (reads) for (const n of [5 + N, 1]) p.scrollTo(n);
				p.quiet();
				for (let i = 0; i < 3; i++) for (const go of [() => out(p, k), () => back(p)]) {
					said.push(go());
					p.quiet();
				}
				said.push(p.heights.zoom, places(p, 5 + N), places(await anew(p), 5 + N));
				expect(said).toEqual([...Array<boolean>(6).fill(true), 1, HOME, HOME]);
			});

			it("a button or Fit within 150 ms of a wheel step is refused, and the ink stays", async () => {
				const { p, N } = await pasted("30 paragraphs"), said: unknown[] = [];
				for (const n of [5 + N, 1]) p.scrollTo(n);
				p.hand(0.5, "ctrl with the wheel", { during: () => void said.push(...p.app((o) => [o.zoomNoteBy(2), o.resetNoteZoom(), o.fitHandwriting()])) });
				p.quiet();
				said.push(at100(p));
				p.quiet();
				expect([...said, places(p, 5 + N)]).toEqual([false, false, "busy", true, HOME]);
			});

			async function underPicture(p: Pane, load: () => void): Promise<number[][]> {
				load();
				p.measure();
				p.quiet();
				if (p.heights.zoom !== 1) at100(p);
				p.quiet();
				return [places(p, 6), OLD.map((m) => Math.round(p.place(m, 6)[1]))];
			}

			it.each([["Fit lands on 100 percent", 1, false], ["Fit lands a hair beside 100 percent", 1.0004, false], ["Fit to 62 percent is refused, the pen is down", 0.62, true]] as const)("%s: the picture pasted before it loads after it, and moves no ink", async (_, k, locked) => {
				const { p, load } = await pasted("a picture", { loaded: false });
				expect(p.app((o) => {
					o.frame.locked = locked;
					const done = o.commitCameraScale(k, { left: 0, top: 0 }, undefined, false, true);
					o.frame.locked = false;
					return done;
				})).toBe(!locked);
				expect(await underPicture(p, load)).toEqual([HOME, [-PICTURE_PX, -PICTURE_PX]]);
			});

			it.each([["Fit", fit], ["a button", button]] as const)("a picture pasted, %s to 62 percent before it loads: the ink under it moves 376 px, with its words", async (_, out) => {
				const { p, load } = await pasted("a picture", { loaded: false });
				out(p, 0.62);
				p.quiet();
				expect(await underPicture(p, load)).toEqual([HOME.map((y) => y + PICTURE_PX - ROW), [-ROW, -ROW]]);
			});
		});
	});

	it.each([10, 30].flatMap((rows) => [0, 0.05, 0.25].map((off) => [rows, off] as const)))("under a paragraph of %s rows, its middle %s px above the border, to 10 percent and back", async (rows, off) => {
		const text = Array<string>(rows).fill(ROWFUL).join(" "), lines = longNote(6, text), m: Mark = { id: "h", tool: "highlighter", line: off > 0 ? 6 : 7, at: off > 0 ? rows * ROW - off : 0 };
		const { p, file } = await tight(lines, "", m), ties: unknown[] = [];
		p.quiet();
		for (const k of [0.5, 0.11, 0.1, 0.5, 1]) {
			p.zoom(k);
			p.quiet();
			ties.push(p.tie(m.id));
		}
		expect([ties, p.place(m)]).toEqual([Array(5).fill(m.line), [m.line, 0]]);
		await same(p, file);
	});

	describe("a row typed at 50 percent in a note measured to its end", () => {
		async function typed(scaled = false): Promise<{ p: Pane; m: Mark }> {
			const lines = longNote(FIRST, SHORT).slice(0, 40), m: Mark = { id: "h", tool: "highlighter", line: FIRST + 1, at: ROW / 2 }, { p } = await tight(lines, SHORT, m);
			p.quiet();
			expect(p.measured, "premise").toBe(40);
			p.zoom(0.5, scaled);
			p.type(ChangeSet.of({ from: p.heights.doc.line(3).to, insert: "\nTyped line." }, p.heights.doc.length));
			p.quiet();
			return { p, m };
		}
		const passes = (p: Pane): number[] => [1, 2, 3, 4, 5].map(() => p.quiet());

		it("back at 100 percent, then out and back three times: it stays on the row it lies on", async () => {
			const { p, m } = await typed();
			p.zoom(1);
			p.quiet();
			expect(rounds(p, m, FIRST + 2)).toEqual(thrice(FIRST + 1, -ROW));
		});

		it("back at 100 percent no pass runs for the zoom alone; a letter typed brings one, and no more while nothing is drawn", async () => {
			const { p } = await typed(true), letter = (): void => p.type(ChangeSet.of({ from: p.heights.doc.line(3).to, insert: "x" }, p.heights.doc.length));
			p.zoom(1, true);
			expect(passes(p), "the zoom alone").toEqual([0, 0, 0, 0, 0]);
			letter();
			expect(passes(p), "a letter typed 2 seconds after the landing: its pass once the 3 seconds are over").toEqual([0, 0, 1, 0, 0]);
			letter();
			expect(passes(p), "a letter typed later: its pass at once").toEqual([1, 0, 0, 0, 0]);
			p.measure(true);
			expect(passes(p), "every guess made again").toEqual([0, 0, 0, 0, 0]);
		});

		it("while a changed line far below waits to be drawn, the pass runs once for each time lines are drawn", async () => {
			const lines = longNote(FIRST, SHORT), m = lastRow(FIRST, SHORT), { p } = await tight(lines, SHORT, m);
			p.quiet();
			p.type(ChangeSet.of([{ from: p.heights.doc.line(3).to, insert: "x" }, { from: p.heights.doc.line(DEEP).to, insert: "x" }], p.heights.doc.length));
			expect(passes(p)).toEqual([1, 0, 0, 0, 0]);
			p.scrollTo(100);
			expect(passes(p)).toEqual([1, 0, 0, 0, 0]);
		});
	});

	it("a letter typed at 100 percent in a note with ink under its last line: the paragraph's highlight stays", async () => {
		const lines = longNote(FIRST, SHORT).slice(0, 40), m = lastRow(FIRST, SHORT), low: Mark = { id: "low", tool: "highlighter", line: 40, at: 4 * ROW };
		const p = await open(lines, (await drawnFile({ lines, marks: [m, low] })).file);
		p.heights.tall = (t, w) => tallOf(t, w) - (t === SHORT && p.heights.zoom <= OUT ? ROW : 0);
		p.quiet();
		p.type(ChangeSet.of({ from: p.heights.doc.line(3).to, insert: "x" }, p.heights.doc.length));
		p.quiet();
		expect(rounds(p, m)).toEqual(thrice(FIRST));
	});

	it.each([["below a closed section: every paragraph's highlight stays", [5, 9], [0, 0, 0]], ["above a closed section: the paragraphs' highlights above the section stay, one under it goes a row down, as before", [35, 39], [0, 0, ROW]]] as const)("a letter typed at 100 percent %s", async (_, [from, to], px) => {
		const lines = longNote(20, SHORT).map((t, i) => ([29, 44].includes(i) ? SHORT : t)), marks = [20, 30, 45].map((n): Mark => ({ ...lastRow(n, SHORT), id: `h${n}` }));
		const p = await open(lines, (await drawnFile({ lines, marks: [...marks, { id: "in", tool: "highlighter", line: from + 2, at: ROW / 2 }] })).file);
		p.heights.tall = (t, w) => tallOf(t, w) - (t === SHORT && p.heights.zoom <= OUT ? ROW : 0);
		p.quiet();
		p.fold([from, to]);
		p.quiet();
		p.type(ChangeSet.of({ from: p.heights.doc.line(25).to, insert: "x" }, p.heights.doc.length));
		p.quiet();
		for (const k of [OUT, 1, OUT, 1]) {
			p.zoom(k);
			p.quiet();
		}
		expect(marks.map((m) => p.place(m))).toEqual(marks.map((m, i) => [m.line + (px[i] ? 1 : 0), px[i]]));
	});

	describe("text changed above it: it takes the line under it at any zoom, as it did before", () => {
		function onPaper(file: string, lines: readonly string[], id: string, n: number): number {
			let top = 0;
			const blocks: BlockLines[] = [], tops: number[] = [];
			lines.forEach((t, i) => {
				const at = top, height = tallOf(t, WIDTH);
				blocks.push({ lineStart: i, lineEnd: i, box: () => ({ top: at, height }), lineHeight: () => ROW });
				tops.push(at);
				top += height + 16;
			});
			const s = parsePage(file, (JSON.parse(file) as { pageId?: string }).pageId ?? "").data.strokes.find((x) => x.id === id)!;
			const [shown] = shownStrokes([s], { lines: [...lines], blocks, skip: [] }, 1, { width: WIDTH, fontPx: FONT, charWidth: CHAR });
			return Math.round((middle(shown!) - tops[n - 1]!) * 100) / 100;
		}
		const INK: Mark[] = (["highlighter", "pen"] as const).map((tool) => ({ id: tool, tool, line: 20, at: ROW / 2 }));
		async function at50(on19 = "Line 19 of the note."): Promise<Pane> {
			const lines = longNote(19, on19), p = await open(lines, (await drawnFile({ lines, marks: INK })).file);
			p.quiet();
			p.zoom(0.5);
			p.quiet();
			expect(INK.map((m) => p.place(m)), "premise: on its words at 50 percent").toEqual([[20, 0], [20, 0]]);
			return p;
		}
		type Change = (doc: Text) => { from: number; to?: number; insert?: string };
		const CHANGES: [string, string | undefined, Change, number, number][] = [
			["a row typed above", undefined, (doc) => ({ from: doc.line(3).to, insert: "\nTyped line." }), 21, 20],
			["a row taken away above", undefined, (doc) => ({ from: doc.line(3).from, to: doc.line(4).from }), 19, 20],
			["the row above taken out up to its line", undefined, (doc) => ({ from: doc.line(19).from, to: doc.line(20).from }), 19, 20],
			["its line joined to the row above", undefined, (doc) => ({ from: doc.line(19).to, to: doc.line(20).from }), 19, 20],
			["a letter that wraps the line above, as the editor guesses", "a".repeat(70) + " " + "b".repeat(16), (doc) => ({ from: doc.line(19).to, insert: "b" }), 20, 19],
			["a letter that wraps the line above, the editor guessing it does not", `${THIN} ${THIN} ${THIN.slice(0, 25)}`, (doc) => ({ from: doc.line(19).to, insert: "b" }), 20, 19],
		];
		it.each(CHANGES)("%s: at 50 percent, in the file, in Reading view, and back at 100 percent", async (_, on19, change, on, over) => {
			const p = await at50(on19), said: Record<string, unknown> = {};
			p.type(ChangeSet.of(change(p.heights.doc), p.heights.doc.length));
			said.pass = p.quiet() > 0;
			said["50 percent"] = INK.map((m) => p.place(m, on));
			said.paper = onPaper(await savedBy(p, 1), p.heights.doc.toJSON(), "highlighter", over);
			p.zoom(1);
			p.quiet();
			said["100 percent"] = INK.map((m) => p.place(m, on));
			const off = (over - on) * ROW, there = [[over, off], [on, off]];
			expect(said).toEqual({ pass: true, "50 percent": there, paper: tallOf(p.heights.doc.line(over).text, WIDTH) - ROW / 2, "100 percent": there });
		});

		it.each([["one under it", 450], ["one far under it, never drawn again", 590]] as const)("a row typed at 100 percent after a zoom, the lines over the highlight guessed again: %s", async (_, line) => {
			const lines = longNote(100, SHORT).map((t, i) => ([199, 299, 399].includes(i) ? SHORT : t)), h: Mark = { id: "highlighter", tool: "highlighter", line, at: ROW / 2 };
			const p = await open(lines, (await drawnFile({ lines, marks: [h] })).file), said: Record<string, unknown> = {};
			for (const n of [600, 1]) {
				p.quiet();
				p.scrollTo(n);
			}
			for (const k of [0.5, 1]) {
				p.zoom(k, true);
				p.quiet();
			}
			p.type(ChangeSet.of({ from: p.heights.doc.line(3).to, insert: "\nTyped line." }, p.heights.doc.length));
			p.quiet();
			said["100 percent, 0.8 seconds after the landing"] = p.place(h, line + 1);
			threeSeconds(p);
			said["100 percent"] = p.tie(h.id);
			p.zoom(0.5, true);
			p.quiet();
			said["50 percent"] = p.place(h, line + 1);
			said.paper = onPaper(await savedBy(p, 1), p.heights.doc.toJSON(), h.id, line);
			p.scrollTo(line);
			p.quiet();
			said["50 percent, there"] = p.place(h, line + 1);
			p.zoom(1, true);
			p.quiet();
			said["back at 100 percent"] = p.place(h, line + 1);
			const there = [line, -ROW];
			expect(said).toEqual({ "100 percent, 0.8 seconds after the landing": [line + 1, -ROW], "100 percent": line, "50 percent": there, paper: ROW / 2, "50 percent, there": there, "back at 100 percent": there });
		});

		it("a row typed at 100 percent, the lines over the highlight guessed too high for the pass to judge it there: it takes the line under it at 40 percent, and in Reading view", async () => {
			const lines = Array.from({ length: 600 }, (_, i) => `Line ${i + 1} `.padEnd(60, "of the note ")), h: Mark = { id: "h", tool: "highlighter", line: 450, at: ROW / 2 }, p = await open(lines, (await drawnFile({ lines, marks: [h] })).file);
			for (const n of [600, 1]) {
				p.quiet();
				p.scrollTo(n);
			}
			for (const k of [0.5, 1]) {
				p.zoom(k);
				p.quiet();
			}
			expect(p.heights.height(450), "premise: guessed higher than a row").toBeGreaterThan(ROW + 1);
			p.type(ChangeSet.of({ from: p.heights.doc.line(3).to, insert: "\nTyped line." }, p.heights.doc.length));
			p.quiet();
			expect(p.tie("h"), "premise: not judged yet, still on its own words").toBe(451);
			p.zoom(0.4);
			p.scrollTo(450);
			p.quiet();
			expect([p.tie("h"), onPaper(await savedBy(p, 1), p.heights.doc.toJSON(), "h", 450)]).toEqual([450, ROW / 2]);
		});

		async function lateAbove(k: number) {
			const lines = longNote(1, "Line 1 of the note."), p = await open(lines, (await drawnFile({ lines, marks: INK })).file), said: unknown[] = [];
			const read = (): void => {
				p.quiet();
				said.push(INK.map((m) => p.place(m, 21)));
			};
			p.quiet();
			p.heights.tall = (t, w) => (t.startsWith("![[") ? ROW : tallOf(t, w));
			p.type(ChangeSet.of({ from: p.heights.doc.line(3).to, insert: "\n![[photo.png]]" }, p.heights.doc.length));
			read();
			if (k !== 1) p.zoom(k, true);
			p.heights.tall = tallOf;
			p.measure();
			read();
			if (k !== 1) p.zoom(1, true);
			read();
			expect(p.logged.late, "premise: the picture's height came late").toBeGreaterThan(0);
			return { p, read, said };
		}
		const over = (line: number, off: number): Place[] => [[line, off], [21, off]];

		it("a picture put in above it at 100 percent loads after the pass at 100 percent, and it takes the line under it at once", async () => {
			expect((await lateAbove(1)).said).toEqual([over(20, -ROW), over(4, -PICTURE_PX), over(4, -PICTURE_PX)]);
		});

		it.each(THEN)("a picture put in above it at 100 percent loads after the pass at 50 percent: back at 100 percent it stands where it did with the older line, in the file too, and takes the line under it once %s and 3 seconds are over since the landing", async (_, act) => {
			const { p, read, said } = await lateAbove(0.5);
			expect(recordsIn(await savedBy(p, 1)).find((s) => s.id === "highlighter")!.lineAnchor.line, "in the file").toBe(20);
			act(p);
			read();
			threeSeconds(p);
			read();
			expect(said).toEqual([over(20, -ROW), over(20, -PICTURE_PX), over(20, -PICTURE_PX), over(20, -PICTURE_PX), over(4, -PICTURE_PX)]);
		});

		it("drawn, moved with the lasso, undone", async () => {
			const p = await at50(), m: Mark = { id: "new", tool: "highlighter", line: 25, at: ROW / 2 }, said: unknown[] = [];
			const read = (): void => {
				p.quiet();
				said.push(p.place(m));
			};
			p.draw(strokeAt("new", "highlighter", p.topOf(25) + ROW / 2));
			read();
			const undo = p.lasso(["new"], 3 * ROW);
			read();
			undo();
			read();
			p.zoom(1);
			read();
			expect(said).toEqual([[25, 0], [28, 3 * ROW], [25, 0], [25, 0]]);
		});

		it("a section above it closed and opened", async () => {
			const p = await at50(), said: unknown[] = [];
			for (const act of [() => p.fold([5, 9]), () => p.fold(null), () => p.zoom(1)]) {
				act();
				p.quiet();
				said.push(INK.map((m) => p.place(m)));
			}
			expect(said).toEqual(Array(3).fill([[20, 0], [20, 0]]));
		});

		it.each([["at 100 percent", 0], ["at 50 percent", 1]] as const)("two panes, one at 50 percent, a row typed in the one %s", async (_, typed) => {
			const lines = longNote(19, "Line 19 of the note."), p = await open(lines, (await drawnFile({ lines, marks: INK })).file), q = await open(lines, null, { beside: p });
			for (const x of [p, q]) x.quiet();
			q.zoom(0.5);
			q.quiet();
			p.view.hasFocus = typed === 0;
			q.view.hasFocus = typed === 1;
			const panes = typed === 0 ? [p, q] : [q, p], said: unknown[] = [], change = ChangeSet.of({ from: p.heights.doc.line(3).to, insert: "\nTyped line." }, p.heights.doc.length);
			const read = (): void => {
				for (const x of panes) x.quiet();
				said.push(INK.map((m) => [...p.place(m, 21), q.place(m, 21)[1]]));
			};
			for (const x of panes) x.type(change);
			read();
			q.zoom(1);
			read();
			expect(said).toEqual(Array(2).fill([[20, -ROW, -ROW], [21, -ROW, -ROW]]));
		});
	});

	describe("an old highlight tied two lines up", () => {
		const h: Mark = { id: "h", tool: "highlighter", line: 20, at: ROW / 2 };
		async function twoUp(): Promise<Pane> {
			const lines = longNote(1, "Line 1 of the note."), { file } = await drawnFile({ lines, marks: [{ id: "up", tool: "pen", line: 18, at: ROW / 2 }, h] });
			return open(lines, tiedTo(file, "h", "up"));
		}

		it("takes its own line at the first pass at 100 percent", async () => {
			const p = await twoUp();
			expect(p.quiet(), "premise: the pass ran").toBeGreaterThan(0);
			expect(p.place(h)).toEqual([20, 0]);
		});

		it.each(THEN)("zoomed out before that pass ran: back at 100 percent it stands on its words with the line it had, and takes its own once %s and 3 seconds are over since the landing", async (_, act) => {
			const p = await twoUp();
			p.zoom(0.5, true);
			p.quiet();
			p.zoom(1, true);
			expect([p.quiet(), p.place(h)], "the zoom alone: no pass, and 0 px").toEqual([0, [18, 0]]);
			act(p);
			p.quiet();
			expect(p.place(h), "within the 3 seconds: the line it had, and 0 px").toEqual([18, 0]);
			expect(threeSeconds(p), "premise: the pass ran").toBeGreaterThan(0);
			expect(p.place(h)).toEqual([20, 0]);
		});
	});

	async function withLoose(lines: string[], marks: Mark[], tall: Heights["tall"]): Promise<string> {
		const day = await open(lines, null, { tall });
		for (const s of marks) {
			day.scrollTo(s.line);
			day.draw(strokeAt(s.id, s.tool, day.topOf(s.line) + s.at));
		}
		day.quiet();
		const page = JSON.parse(await day.saved()) as { strokes: { id: string; lineAnchor?: object }[] };
		for (const s of page.strokes) if (s.id === "loose") s.lineAnchor = undefined;
		return JSON.stringify(page);
	}
	const WAYS: [string, number[]][] = [["245", [2.45, 1]], ["25", [0.25, 1]], ["10", [0.1, 1]], ["25, 100, 25", [0.25, 1, 0.25, 1]], ["100, 245 after a pass at 100", [1, 2.45, 1]]];
	const STOPS: [string, number][] = [["with a rest there", 4], ["back before the second look", 1]];
	it.each(WAYS.flatMap(([way, zooms]) => STOPS.flatMap(([stop, rests]) => [true, false].map((there) => [way, stop, there ? "out there too" : "only back at 100", zooms, rests, there] as const))))("on a picture of 324 px, out to %s percent %s, the picture one row high for the app %s: the highlight keeps its line, and so in the file, with ink that waits below it", async (_way, _stop, _guess, zooms, rests, there) => {
		const TALL = 324, m: Mark = { id: "h", tool: "highlighter", line: 6, at: 150 }, loose: Mark = { id: "loose", tool: "pen", line: 90, at: ROW / 2 };
		const lines = longNote(6, "A photo ![[photo.png]] in a line of text.").map((t, i) => (i + 1 === 80 ? "A row with $a$ in it." : t));
		const picture = (px: number) => (t: string, w: number): number => (t.includes("![[photo") ? px : tallOf(t, w)), p = await open(lines, await withLoose(lines, [m, loose], picture(TALL)), { tall: picture(TALL) });
		for (let i = 0; i < 3; i++) p.quiet();
		expect([p.place(m), p.tie("loose")], "premise: one stands on its line, one has none").toEqual([[6, 0], undefined]);
		for (const [i, k] of zooms.entries()) {
			const last = i === zooms.length - 1;
			p.heights.tall = picture(last || (there && k !== 1) ? ROW : TALL);
			p.zoom(k, true);
			for (let n = 0; n < (last ? 5 : rests); n++) p.quiet();
		}
		const inFile = JSON.parse(await savedBy(p, 1)) as { strokes: { id: string; lineAnchor?: { line: number; top: number } }[] }, of = (id: string) => inFile.strokes.find((s) => s.id === id)!.lineAnchor;
		expect.soft([p.tie("h"), of("h")!.line, of("h")!.top]).toEqual([6, 6, 120]);
		expect.soft([undefined, 90], "the other one's line in the file, if it has one").toContain(of("loose")?.line);
		p.heights.tall = picture(TALL);
		p.measure();
		p.quiet();
		expect.soft(p.place(m), "once the picture is read").toEqual([6, 0]);
	});
	it.each([["one row", ROW], ["100 px", 100]] as const)("on a picture of 324 px in a line of text that the app counts as %s after a zoom to 245 percent and back: the highlight keeps its line and its top, in the file too, and stands on its words once the picture is read", async (_, guess) => {
		const TALL = 324, m: Mark = { id: "h", tool: "highlighter", line: 6, at: 150 }, lines = longNote(6, "A photo ![[photo.png]] in a line of text.");
		const picture = (px: number) => (t: string, w: number): number => (t.includes("![[photo") ? px : tallOf(t, w)), day = await open(lines, null, { tall: picture(TALL) });
		day.draw(strokeAt(m.id, m.tool, day.topOf(6) + m.at));
		day.quiet();
		const file = await day.saved(), p = await open(lines, file, { tall: picture(TALL) });
		p.quiet();
		expect(p.place(m), "premise: it stands where it was drawn").toEqual([6, 0]);
		p.heights.tall = picture(guess);
		for (const k of [2.45, 1]) {
			p.zoom(k);
			p.quiet();
		}
		expect(Math.round(p.heights.height(6)), "premise: the picture stands at the guess").toBe(guess);
		expect.soft(p.tie("h"), "the guess stands").toBe(6);
		await same(p, file);
		p.heights.tall = picture(TALL);
		p.measure();
		p.quiet();
		expect(p.place(m)).toEqual([6, 0]);
	});
});

describe("old ink without a line, far under a picture that was read, then a zoom further down", () => {
	const PIC = 4, LINES = Array.from({ length: 600 }, (_, i) => (i + 1 === PIC ? "![[photo.png]]" : `Line ${i + 1} of the note.`));
	const LOOSE: Mark = { id: "loose", tool: "pen", line: 300, at: ROW / 2 }, TIED: Mark = { ...LOOSE, id: "tied" }, BOTH = [LOOSE, TIED];
	const picture = (px: number) => (t: string, w: number): number => (t.startsWith("![[photo") ? px : t.startsWith("![[small") ? 60 : tallOf(t, w));
	async function opened(px: number, rows = false): Promise<Pane> {
		const day = await open(LINES, null, { tall: picture(px) });
		for (const m of BOTH) {
			day.scrollTo(m.line);
			day.draw(strokeAt(m.id, m.tool, day.topOf(m.line) + m.at));
		}
		day.quiet();
		const page = JSON.parse(await day.saved()) as { strokes: { id: string; lineAnchor?: unknown }[] };
		delete page.strokes.find((s) => s.id === LOOSE.id)!.lineAnchor;
		const p = await open(LINES, JSON.stringify(page), { tall: picture(px), rows });
		p.quiet();
		return p;
	}
	function twoZooms(p: Pane, px: number, k: number, scaled = false): void {
		p.heights.tall = picture(ROW);
		p.zoom(1.5, scaled);
		p.quiet();
		p.heights.tall = picture(px);
		p.measure();
		p.quiet();
		p.heights.scroll(p.heights.top(60));
		p.zoom(k, scaled);
		expect(p.heights.lines.from, "premise: the picture is not drawn").toBeGreaterThan(PIC);
		p.quiet();
		expect(p.tie(LOOSE.id), "premise: no line yet").toBeUndefined();
	}
	const down = (p: Pane): void => {
		p.scrollTo(LOOSE.line);
		p.quiet();
	};
	const both = (p: Pane): Place[] => BOTH.map((m) => p.place(m));
	const home = (p: Pane, scaled = false): Place[] => {
		p.zoom(1, scaled);
		p.scrollTo(1);
		p.quiet();
		down(p);
		return both(p);
	};
	const HOME: Place[] = BOTH.map((m) => [m.line, 0]);
	function homeAndRest(p: Pane): Place[] {
		const waits = (at: Place[], when: string): void => expect([HOME, [[undefined, 0], HOME[1]]], when).toContainEqual(at);
		waits(home(p, true), "back at 100 percent, at the ink");
		for (let i = 1; i <= 16; i++) {
			p.quiet();
			waits(both(p), `${i} times 0.4 seconds later`);
		}
		return both(p);
	}

	it("a letter typed into the picture's line while it is not drawn: the ink stays on its words, and the stroke without a line waits until the rows were gone past once more", async () => {
		const p = await opened(324, true);
		twoZooms(p, 324, 2.45, true);
		p.type(ChangeSet.of({ from: p.heights.doc.line(PIC).to, insert: "x" }, p.heights.doc.length));
		p.quiet();
		down(p);
		expect([undefined, LOOSE.line], "at the ink, still zoomed in").toContain(p.tie(LOOSE.id));
		expect(p.tie(TIED.id), "at the ink, still zoomed in").toBe(TIED.line);
		homeAndRest(p);
		p.scrollTo(1);
		p.quiet();
		down(p);
		expect(both(p), "gone past the rows once more").toEqual(HOME);
		expect(recordsIn(await savedBy(p, 1)).map((s) => s.lineAnchor.line), "in the file").toEqual([LOOSE.line, TIED.line]);
	});

	it("the picture replaced by one of 60 px while it is not drawn: the ink keeps its place on the page", async () => {
		const p = await opened(324), line = p.heights.doc.line(PIC);
		twoZooms(p, 324, 2.45);
		p.type(ChangeSet.of({ from: line.from, to: line.to, insert: "![[small.png]]" }, p.heights.doc.length));
		p.quiet();
		down(p);
		expect(home(p).map((at) => at[1])).toEqual([264, 264]);
	});

	it("the editor reads its lines in a narrower box while zoomed, the app keeping the width of 100 percent, and back: the ink is on its words, and has its line once 3 seconds are over since the landing", async () => {
		const p = await opened(324, true);
		twoZooms(p, 324, 2.45, true);
		for (const w of [500, WIDTH]) {
			p.resize(w);
			p.quiet();
		}
		expect(homeAndRest(p)).toEqual(HOME);
	});

	it.each([["under the ink", 400], ["over the ink", 150]] as const)("three lines pasted %s and never scrolled to, a picture whose file never comes: the ink takes the line it lies on once they are scrolled to", async (_, at) => {
		const p = await opened(ROW);
		p.heights.tall = (t, w) => (t.startsWith("![[") ? ROW : tallOf(t, w));
		p.type(ChangeSet.of({ from: p.heights.doc.line(at).to, insert: "\n![[never.png]]\nPasted line.\nPasted line." }, p.heights.doc.length));
		p.quiet();
		p.zoom(1.5);
		p.quiet();
		p.heights.scroll(p.heights.top(60));
		p.zoom(2.5);
		p.quiet();
		p.scrollTo(410);
		p.quiet();
		expect(p.tie(LOOSE.id)).toBe(300);
		expect(home(p)).toEqual(HOME);
	});
});
