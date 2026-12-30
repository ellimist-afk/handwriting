import * as cmView from "@codemirror/view";
import { Decoration, WidgetType, type DecorationSet } from "@codemirror/view";
import { ChangeSet, Text } from "@codemirror/state";
import { InkOverlayPlugin, inlineInk } from "../src/inline/InkOverlay";
import { targetAt, type AttachmentRecord } from "../src/inline/InkAttachments";
import type { LineAnchors } from "../src/inline/LineAnchor";
import { computeBBox, type InkPoint, type InkStroke } from "../src/ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../src/model/PageData";

interface Block { from: number; to: number; top: number; bottom: number; height: number; type: unknown; widget: unknown }
interface Oracle { setDoc(doc: Text): Oracle; refresh(whiteSpace: string, lineHeight: number, charWidth: number, textHeight: number, lineLength: number, known: number[]): boolean }
interface Changed { fromA: number; toA: number; fromB: number; toB: number }
interface HeightMap {
	height: number;
	lineAt(pos: number, type: number, oracle: Oracle, top: number, offset: number): Block;
	forEachLine(from: number, to: number, oracle: Oracle, top: number, offset: number, f: (b: Block) => void): void;
	applyChanges(decorations: DecorationSet[], old: Text, oracle: Oracle, changes: Changed[]): HeightMap;
	updateHeight(oracle: Oracle, offset: number, force: boolean, measured: unknown): HeightMap;
}
const cm = (cmView as unknown as { __test: {
	HeightMap: { empty(): HeightMap };
	HeightOracle: new (wrapping: boolean) => Oracle;
	MeasuredHeights: new (from: number, heights: number[]) => unknown;
	ChangedRange: { new (fromA: number, toA: number, fromB: number, toB: number): Changed; extendWithRanges(diff: Changed[], ranges: number[]): Changed[] };
	clearHeightChangeFlag(): void;
	getHeightChangeFlag(): boolean;
} }).__test;

export const ROW = 24;
const HEADING = 40;
const PAGE_ID = "6a670000-0000-4000-8000-000000000160";
const SIG = { width: 700, fontPx: 16, charWidth: 8 };
const CARET = { ranges: [{ from: 0, to: 0 }] };

function tallOf(text: string): number {
	if (text.startsWith("#")) return HEADING;
	const rows = /(\d) rows/.exec(text);
	return rows ? Number(rows[1]) * ROW : ROW;
}

class Drawn extends WidgetType {
	constructor(readonly px: number) {
		super();
	}
	toDOM(): HTMLElement {
		throw new Error("no page here");
	}
}

interface Request { read?: (view: unknown) => unknown; write?: (read: unknown, view: unknown) => void }

Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });

export class Pane {
	readonly overlay: InkOverlayPlugin;
	private folds: DecorationSet = Decoration.none;
	private drawn: DecorationSet = Decoration.none;
	private readonly oracle = new cm.HeightOracle(false);
	private map: HeightMap;
	private readonly requests = new Set<Request>();
	private readonly timers: (() => void)[] = [];
	private readonly view;

	constructor(readonly path: string, public doc: Text, o: { folded?: [number, number][]; widgets?: [number, number, number][]; over?: [number, number][]; focus?: boolean } = {}) {
		this.oracle.refresh("pre", ROW, SIG.charWidth, ROW, 100, []);
		this.folds = Decoration.set((o.folded ?? []).map(([a, b]) => this.hide(a, b)), true);
		const over = (o.over ?? []).map(([n, px]) => Decoration.widget({ block: true, side: -1, widget: new Drawn(px) }).range(doc.line(n).from));
		this.drawn = Decoration.set([...(o.widgets ?? []).map(([a, b, px]) => Decoration.replace({ block: true, widget: new Drawn(px) }).range(doc.line(a).from, doc.line(b).to)), ...over], true);
		this.map = cm.HeightMap.empty().applyChanges([this.folds, this.drawn], Text.empty, this.oracle.setDoc(doc), [new cm.ChangedRange(0, 0, 0, doc.length)]);
		const win = { setTimeout: (f: () => void) => this.timers.push(f), clearTimeout: () => {}, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} };
		this.view = {
			state: { doc, selection: CARET }, viewport: { from: 0, to: doc.length }, inView: true, hasFocus: o.focus ?? true, scaleY: 1,
			lineBlockAt: (pos: number) => this.map.lineAt(pos, 0, this.oracle, 0, 0),
			requestMeasure: (r?: Request) => void (r && this.requests.add(r)),
			dom: { ownerDocument: { visibilityState: "visible", defaultView: win } },
		};
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		const noop = () => {};
		Object.assign(overlay, {
			view: this.view, filePath: () => path, container: {}, fontZoom: 1, pinchScaleNow: 1, pinchRefScale: null, frame: { locked: false, begin: noop, end: noop },
			builder: null, router: null, lineAnchorPassTimer: 0, lineDrawnAt: 0, lineWindowMeasure: { write: () => overlay.lineWindowMeasured() },
			lineAnchorsMoved: noop, applyColumnHold: noop, requestLineBoxes: noop,
			followRefAt: (pos: number) => ({ x: 0, y: this.map.lineAt(pos, 0, this.oracle, 0, 0).top }),
		});
		this.overlay = overlay;
		overlay.resolveAttachedText(path);
		this.measure();
		overlay.lineSignatureMeasured(SIG);
		this.measure();
	}

	get anchors(): LineAnchors {
		return this.overlay.lineAnchors;
	}

	top(n: number): number {
		return this.map.lineAt(this.doc.line(n).from, 0, this.oracle, 0, 0).top;
	}

	private hide(first: number, last: number) {
		return Decoration.replace({}).range(this.doc.line(first - 1).to, this.doc.line(last).to);
	}

	private tell(measure: boolean, u: { heightChanged?: boolean; viewportChanged?: boolean; changes?: ChangeSet; start?: Text }): void {
		const docChanged = !!u.changes && !u.changes.empty;
		this.overlay.updateLineAnchors({
			docChanged, heightChanged: !!u.heightChanged, viewportChanged: !!u.viewportChanged, geometryChanged: docChanged || !!u.heightChanged, selectionSet: false,
			transactions: measure ? [] : [{ docChanged, effects: docChanged ? [] : [{}] }], changes: u.changes, startState: { doc: u.start ?? this.doc }, state: this.view.state,
		} as unknown as Parameters<InkOverlayPlugin["updateLineAnchors"]>[0]);
	}

	private transact(changes: ChangeSet, folds: DecorationSet, touched: number[]): void {
		const start = this.doc, was = this.map.height, { from, to } = this.view.viewport;
		this.doc = changes.apply(start);
		this.view.state = { doc: this.doc, selection: CARET };
		this.view.viewport = { from: this.doc.lineAt(changes.mapPos(from, -1)).from, to: this.doc.lineAt(changes.mapPos(to, 1)).to };
		this.folds = folds;
		this.drawn = this.drawn.map(changes);
		const diff: Changed[] = [];
		changes.iterChangedRanges((fromA, toA, fromB, toB) => diff.push(new cm.ChangedRange(fromA, toA, fromB, toB)));
		cm.clearHeightChangeFlag();
		this.map = this.map.applyChanges([this.folds, this.drawn], start, this.oracle.setDoc(this.doc), cm.ChangedRange.extendWithRanges(diff, touched));
		this.tell(false, { heightChanged: this.map.height !== was || cm.getHeightChangeFlag(), changes, start });
	}

	fold(first: number, last: number): void {
		const r = this.hide(first, last);
		this.transact(ChangeSet.empty(this.doc.length), this.folds.update({ add: [r], sort: true }), [r.from, r.to]);
		this.measure();
	}

	unfold(first?: number): void {
		const at = first === undefined ? -1 : this.doc.line(first - 1).to, touched: number[] = [];
		const folds = this.folds.update({ filter: (from, to) => {
			if (at >= 0 && from !== at) return true;
			touched.push(from, to);
			return false;
		} });
		this.transact(ChangeSet.empty(this.doc.length), folds, touched.length > 0 ? [Math.min(...touched), Math.max(...touched)] : []);
		this.measure();
	}

	edit(changes: ChangeSet): void {
		this.transact(changes, this.folds.map(changes), []);
		this.measure();
	}

	show(first: number, last: number): void {
		this.view.viewport = { from: this.doc.line(first).from, to: this.doc.line(last).to };
		this.tell(true, { viewportChanged: true });
		this.measure();
	}

	measure(): void {
		for (let turn = 0; turn < 5; turn++) {
			const { from, to } = this.view.viewport, heights: number[] = [], was = this.map.height;
			const parts = (b: Block): Block[] => (Array.isArray(b.type) ? b.type : [b]);
			this.map.forEachLine(from, to, this.oracle, 0, 0, (b) => heights.push(...parts(b).map((p) => (p.widget instanceof Drawn ? p.widget.px : tallOf(this.doc.lineAt(p.from).text)))));
			cm.clearHeightChangeFlag();
			this.map = this.map.updateHeight(this.oracle, 0, false, new cm.MeasuredHeights(from, heights));
			const changed = this.map.height !== was || cm.getHeightChangeFlag();
			if (changed) this.tell(true, { heightChanged: true });
			const asked = [...this.requests];
			this.requests.clear();
			const read = asked.map((r) => r.read?.(this.view));
			asked.forEach((r, i) => r.write?.(read[i], this.view));
			if (!changed && asked.length === 0) return;
		}
	}

	wait(): boolean {
		const due = this.timers.length > 0;
		for (let turn = 0; turn < 5 && this.timers.length > 0; turn++) {
			this.overlay.lineDrawnAt = -1e9;
			this.timers.shift()!();
		}
		this.measure();
		return due;
	}

	shownAt(id: string): number {
		return Math.round(this.anchors.shownOf(strokeOf(this.path, id)).bbox.y * 1000) / 1000;
	}

	write(tool: "pen" | "highlighter", id: string, n: number, y = ROW / 2, x = 40): InkStroke {
		const at = this.top(n) + y, width = tool === "pen" ? 2.2 : 16;
		const points: InkPoint[] = Array.from({ length: 6 }, (_, i) => ({ x: x + i * 30, y: at + (i % 2) * 0.5, pressure: 0.5, t: i * 8 }));
		const s: InkStroke = { id, tool, color: tool === "pen" ? "#111111" : "#ffd60a", width, points, bbox: computeBBox(points, width * 2), createdAt: 1 };
		this.overlay.anchorNewInk(this.path, [s]);
		inlineInk.commit(this.path, s);
		return s;
	}

	attach(id: string, ids: string[], n: number): void {
		const line = this.doc.line(n), p = strokeOf(this.path, ids[0]!).points[0]!;
		const record: AttachmentRecord = {
			v: 1, id, strokeIds: ids, target: targetAt(this.doc.toString(), line.from, line.to, "paragraph"),
			ref: { x: 0, y: this.top(n) }, layout: { width: SIG.width, font: SIG.fontPx }, probe: { id: ids[0]!, x: p.x, y: p.y },
		};
		inlineInk.setAttachments(this.path, [...inlineInk.attachments(this.path), record], false);
		this.overlay.resolveAttachedText(this.path);
		this.measure();
	}
}

export const NOTE = Text.of([
	"# Title", "intro words here", "",
	"## Section", "first hidden words", "middle hidden words of 3 rows", "### Inner section", "inner words", "more inner words", "last hidden words",
	"after the section", "",
	"- a list item", "  - one under it", "  - two under it", "",
	"> [!note] A callout", "> its first words", "> its last words", "",
	"| a | b |", "| - | - |", "| c | d |", "| e | f |", "",
	"$$", "x + y", "$$", "",
	...Array.from({ length: 40 }, (_, i) => `more words ${i + 1}`),
]);

let notes = 0;
export const freshPath = (): string => `folded-note-${++notes}.md`;

export function fileWith(write: (p: Pane) => void): string {
	const p = new Pane(freshPath(), NOTE);
	write(p);
	p.wait();
	return fileOf(p.path);
}

export function opened(file: string, o: ConstructorParameters<typeof Pane>[2] = {}): Pane {
	const path = freshPath();
	readFile(path, file);
	const p = new Pane(path, NOTE, o);
	p.wait();
	return p;
}

export const inkOf = (path: string): readonly InkStroke[] => inlineInk.strokes(path);
export const strokeOf = (path: string, id: string): InkStroke => inkOf(path).find((s) => s.id === id)!;

export function fileOf(path: string): string {
	return serializePage({ ...emptyPage(PAGE_ID), surface: "inline", strokes: [...inkOf(path)], attachments: [...inlineInk.attachments(path)] });
}

export function readFile(path: string, file: string): void {
	const { data } = parsePage(file, PAGE_ID), rec = inlineInk.record(path);
	rec.pageId = PAGE_ID;
	rec.basePage = data;
	rec.strokes = data.strokes;
	inlineInk.setAttachments(path, data.attachments ?? [], false);
}

export function savedLine(file: string, id: string): { line: number; top: number } | null {
	const a = (JSON.parse(file) as { strokes: { id: string; lineAnchor?: { line: number; top: number } }[] }).strokes.find((s) => s.id === id)?.lineAnchor;
	return a ? { line: a.line, top: a.top } : null;
}
