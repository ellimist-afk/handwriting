import { afterEach, beforeEach, vi } from "vitest";
import { EditorState, StateEffect, Transaction, type ChangeSet, type TransactionSpec } from "@codemirror/state";
import { BlockType, EditorView, type ViewUpdate } from "@codemirror/view";
import { history, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { inkHistorySupport } from "./InkHistory";
import type { InlineInkHost } from "./InlineInkStore";
import type { AttachmentRecord } from "./InkAttachments";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, serializePage, type PageData, type ParseResult } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";

export const LH = 30, CH = 8;

export const disk = new Map<string, PageData>(), written = new Map<string, string>(), pageOf = new Map<string, string>();
export const from = { incoming: null as PageData | null };

export function useNotes(): void {
	beforeEach(() => {
		vi.stubGlobal("window", globalThis);
		inlineInk.attachHost({
			readPageId: (p: string) => pageOf.get(p) ?? null,
			claimId: async (p: string) => ({ pageId: pageOf.get(p)! }),
			loadSidecar: async (id: string): Promise<ParseResult> => ({ data: disk.get(id)!, recovered: false }),
			scheduleSidecar(id: string, page: PageData) { written.set(id, serializePage(page)); },
			prepareExternalAdoption: async (id: string) => ({ kind: "prepared", prepared: { pageId: id, data: from.incoming!, reused: false, mtime: 1, stamp: "s" } }),
			acceptExternalAdoption() {},
			notify() {},
		} as unknown as InlineInkHost);
	});
	afterEach(() => {
		dropNotes();
		(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});
}

export function dropNotes(): void {
	for (const p of pageOf.keys()) inlineInk.handleDelete(p);
	for (const m of [disk, written, pageOf]) m.clear();
}

let serial = 0;
export async function newNote(page?: PageData): Promise<{ path: string; pageId: string }> {
	const n = ++serial, path = `text-put-in-${n}.md`, pageId = `text-put-in-id-${n}`;
	pageOf.set(path, pageId);
	disk.set(pageId, page ? { ...page, pageId } : { ...emptyPage(pageId), surface: "inline" });
	await inlineInk.ensureLoaded(path);
	return { path, pageId };
}

export function stroke(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2].map((i) => ({ x: x + i * 4, y: y + i, t: i, pressure: 0.5 }));
	return { id, tool: "pen", color: "#111111", width: 2, createdAt: 1, points, bbox: computeBBox(points, 2) };
}
const near = (n: number) => Math.round(n * 100) / 100 + 0;
export const places = (list: readonly InkStroke[]): Record<string, number[][]> => Object.fromEntries(list.map((s) => [s.id, s.points.map((p) => [near(p.x), near(p.y)])]));
export const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
export const bare = (a: AttachmentRecord | undefined) => {
	if (!a) return null;
	const rest = copy(a);
	delete rest.shown;
	return rest;
};

type Measure = { read: (v: EditorView) => unknown; write?: (value: unknown, v: EditorView) => void };

export function pane(path: string, doc: string, focused: () => boolean) {
	const win = { requestAnimationFrame: () => 1, cancelAnimationFrame() {}, setTimeout: () => 1, clearTimeout() {} };
	const box = { left: 0, top: 0, right: 900, bottom: 900, width: 900, height: 900 };
	const scrollDOM = { scrollTop: 0, scrollLeft: 0, clientTop: 0, clientLeft: 0, clientWidth: 900, clientHeight: 900, offsetWidth: 900,
		getBoundingClientRect: () => box };
	const camera = { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) };
	const source = { surface: { camera, cssScale: 1, lastSyncRectLeft: 0, lastSyncRectTop: 0 }, strokes: (p: string) => inlineInk.strokes(p) };
	const snapshot = StateEffect.define<number>();
	let snapshots = 0;
	let state = EditorState.create({ doc, extensions: [history(), inkHistorySupport(() => source)] });
	const measures: Measure[] = [];
	let made: ChangeSet[] = [];
	const block = (n: number) => {
		const l = state.doc.line(n);
		return { from: l.from, to: l.to, top: (n - 1) * LH, bottom: n * LH, height: LH, type: BlockType.Text };
	};
	const view = {
		get state() { return state; }, dispatch, scrollDOM, scrollSnapshot: () => snapshot.of(++snapshots),
		get viewport() { return { from: 0, to: state.doc.length }; },
		get hasFocus() { return focused(); }, focus() {}, inView: true,
		dom: { isConnected: true, ownerDocument: { defaultView: win, visibilityState: "visible" } },
		scaleY: 1, defaultLineHeight: LH, documentTop: 0,
		lineBlockAt: (pos: number) => block(state.doc.lineAt(pos).number),
		lineBlockAtHeight: (y: number) => block(Math.max(1, Math.min(state.doc.lines, Math.floor(y / LH) + 1))),
		coordsAtPos(pos: number) {
			const l = state.doc.lineAt(pos), left = CH * (pos - l.from);
			return { left, right: left, top: (l.number - 1) * LH, bottom: l.number * LH };
		},
		requestMeasure(m?: Measure) { if (m && !measures.includes(m)) measures.push(m); },
	};
	const layout = (): LineLayout => ({ lines: state.doc.lines, lineText: (n) => state.doc.line(n).text, lineTop: (n) => (n - 1) * LH, pxPerWorld: 1 });
	const anchors = new LineAnchors(layout, focused);
	anchors.setSignature({ width: 600, fontPx: 16, charWidth: CH });
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	Object.assign(overlay, {
		view, camera, lineAnchorState: anchors, filePath: () => path, selection: new SelectionModel(), selectionBounds: () => null,
		fontZoom: 1, cssScale: 1, scale: 1, pinchScaleNow: 1, pinchPreview: false, pinchRefScale: null,
		container: { getBoundingClientRect: () => box }, inkInputPanX: () => 0, inkInputPanY: () => 0,
		frame: { locked: false }, refFontPx: 0, lineAnchorPassTimer: 0, lineDrawnAt: 0,
		ownsMarkdownEditorRoot: () => false, unmount() {}, handleResize() {}, adoptStoredFontRef() {}, endLiveGestureForHistory() {},
		retakeLineAnchors() {}, lineAnchorsMoved() {}, scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {}, refreshStrip() {},
	});
	Object.defineProperty(overlay, "winRef", { value: win });
	function dispatch(input: Transaction | TransactionSpec): void {
		const tr = input instanceof Transaction ? input : state.update(input);
		const startState = state;
		state = tr.state;
		if (tr.docChanged) made.push(tr.changes);
		const update = { view, startState, state, transactions: [tr], changes: tr.changes, docChanged: tr.docChanged } as unknown as ViewUpdate;
		overlay.updateInner(update);
		anchors.tracks(path, inlineInk.strokes(path));
		if (tr.docChanged) {
			overlay.followDocChanged(path, update);
			overlay.requestFollowMeasure();
		}
		for (const listen of state.facet(EditorView.updateListener)) listen(update);
	}
	anchors.tracks(path, inlineInk.strokes(path));
	const drain = async () => {
		const v = view as unknown as EditorView;
		for (let i = 0; i < 20; i++) {
			const batch = measures.splice(0), read = batch.map((m) => m.read(v));
			batch.forEach((m, j) => m.write?.(read[j], v));
			await Promise.resolve();
			if (measures.length === 0) return;
		}
		throw new Error("the measures do not come to rest");
	};
	return {
		overlay, anchors, dispatch, drain,
		text: () => state.doc.toString(),
		undos: () => undoDepth(state),
		redos: () => redoDepth(state),
		run: (side: "undo" | "redo") => (side === "undo" ? undo : redo)({ state, dispatch }),
		took(): ChangeSet[] {
			const out = made;
			made = [];
			return out;
		},
		follows: (id: string) => anchors.follow.followsText(id),
		async shown() {
			overlay.attachedGroups(path);
			overlay.requestFollowMeasure();
			await drain();
			return places(inlineInk.strokes(path).map((s) => anchors.shownOf(s)));
		},
		paints: (id: string, ink: readonly string[]) => overlay.attachedGroups(path).some((g) => g.id === id && ink.every((s) => g.members.some((m) => m.id === s))),
	};
}
export type Pane = ReturnType<typeof pane>;
