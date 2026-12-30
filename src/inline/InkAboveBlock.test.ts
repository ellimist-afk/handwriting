import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { history, redo, undo } from "@codemirror/commands";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { type BlockInfo, BlockType, EditorView } from "@codemirror/view";
import { BlockSvgWriter } from "../blocks/BlockSvgWriter";
import { newBlockPage } from "../blocks/BlockMake";
import { BLOCK_INSERT_SEEN_KEY } from "../blocks/BlockInsertAsk";
import { textTie } from "../images/NoteImageFollow";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage } from "../model/PageData";
import { SelectionModel } from "../objects/SelectionModel";
import { type AttachmentRecord, NOTE_LINK, targetAt, targetsNote } from "./InkAttachments";
import type { InkOp } from "./InkHistory";
import type { LineLayout } from "./LineAnchor";

const shown = vi.hoisted(() => ({ path: "note.md" }));
vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	return {
		...(await original<object>()),
		editorInfoField: StateField.define({ create: () => ({ file: { path: shown.path } }), update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => true, update: (v) => v }),
	};
});
const { editorInfoField, editorLivePreviewField, MarkdownView, TFile } = await import("obsidian");
const { blockEmbedField, dropPlaced, placeDraft } = await import("../blocks/BlockEmbedExtension");
const { insertHandwritingBlock } = await import("../blocks/BlockInsert");
const { InkOverlayPlugin } = await import("./InkOverlay");
const { inlineInk, instances } = await import("./InkOverlayRegistry");
const { inkApplied, inkEffect, inkHistorySupport, invertInkOp } = await import("./InkHistory");
const { LineAnchors } = await import("./LineAnchor");

const ROW = 20, CW = 8, NOTE_ID = "6128f6fb-7e34-43f0-8a01-a8b1e74098b9", FIRST = `${NOTE_ID}.block900001`;
const LINES = ["First paragraph with words.", "It has a second line.", "", "", "", "", "", "Second paragraph here.", "", "Third paragraph."];
const LONG = "A paragraph " + "of words that wrap ".repeat(16);

function ink(id: string, x0: number, x1: number, y0: number, y1: number): InkStroke {
	const points = Array.from({ length: 9 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / 8, y: i % 2 ? y1 : y0, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

let n = 0;
const clean: (() => void)[] = [];
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: `${ROW}px`, fontSize: "16px", getPropertyValue: () => "" }));
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	for (const stop of clean.splice(0)) stop();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

async function pane(strokes: InkStroke[], { lines = LINES, zoom = 1, width = 640, again, told = false }: { lines?: string[]; zoom?: number; width?: number; again?: string; told?: boolean } = {}) {
	const path = (shown.path = again ?? `above-block-${++n}.md`), row = ROW * zoom, pageId = NOTE_ID;
	if (!again) inlineInk.attachHost({
		readPageId: () => pageId, claimId: async () => ({ pageId }), scheduleSidecar() {}, scheduleSidecarNow: async () => {}, notify() {},
		loadSidecar: async () => {
			const page = emptyPage(pageId);
			page.surface = "inline";
			page.strokes.push(...strokes);
			return { data: page, recovered: false };
		},
	} as never);
	await inlineInk.ensureLoaded(path);
	const page = newBlockPage(FIRST, { width: 600, rowPx: ROW });
	const host = { noteFor: () => path, resolveSvg: () => null, rowPx: () => ROW, places: { read: () => ({ places: [], twice: [], unplaced: [] }), picture: () => null, watch: () => () => {} } };
	const field = blockEmbedField(host as never, { peek: () => null, pageOf: () => page });
	let refuse: (() => TransactionSpec[]) | null = null;
	const filter = EditorState.transactionFilter.of((tr) => (refuse && tr.effects.some((e) => e.is(placeDraft)) ? refuse() : tr));
	const heights = new Map<string, number>(), measures = new Set<{ read(): unknown; write(m: unknown): void }>();
	const widgetsAt = (pos: number): { widget: { pageId: string }; after: boolean }[] => {
		const out: { widget: { pageId: string }; after: boolean }[] = [];
		for (const set of view.state.facet(EditorView.decorations)) {
			if (typeof set === "function") continue;
			for (const it = set.iter(); it.value; it.next()) {
				const spec = it.value.spec as { widget?: { pageId: string }; side: number };
				if (it.from === pos && it.to === pos && spec.widget) out.push({ widget: spec.widget, after: spec.side > 0 });
			}
		}
		return out;
	};
	let wide = width, held = false;
	const colsOf = (): number => Math.floor(wide / (CW * zoom)), rowsOf = (letters: number): number => Math.max(1, Math.ceil(letters / colsOf()));
	let shut: { at: number; to: number; type: BlockType } | null = null;
	const inShut = (k: number): boolean => shut !== null && k > shut.at && k <= shut.to;
	const block = (k: number): BlockInfo => {
		if (inShut(k)) return block(shut!.at);
		let top = 0;
		for (let i = 1; ; i++) {
			if (inShut(i)) continue;
			const line = view.state.doc.line(i), on = widgetsAt(line.from), text = row * rowsOf(line.length);
			if (i === k && shut?.at === k) return { from: line.from, to: view.state.doc.line(shut.to).to, top, height: text, bottom: top + text, type: shut.type } as BlockInfo;
			if (i === k && on.length === 0) return { from: line.from, to: line.to, top, height: text, bottom: top + text, type: BlockType.Text } as BlockInfo;
			let at = top;
			const parts = on.map(({ widget }) => {
				const height = (heights.get(widget.pageId) ?? 60) * zoom, part = { from: line.from, to: line.from, top: at, height, bottom: (at += height), type: BlockType.WidgetBefore, widget };
				return part;
			});
			if (i === k) return { from: line.from, to: line.to, top, height: at + text - top, bottom: at + text, type: [...parts, { from: line.from, to: line.to, top: at, height: text, bottom: at + text, type: BlockType.Text, widget: null }] } as unknown as BlockInfo;
			top = at + text;
		}
	};
	const layout = (): LineLayout | null => overlay.lineLayout();
	const anchors = new LineAnchors(layout), selection = new SelectionModel(), nothing = (): void => {};
	const view = {
		state: EditorState.create({ doc: lines.join("\n"), extensions: [history(), inkHistorySupport(), editorInfoField as never, editorLivePreviewField as never, field, filter] }),
		scaleY: 1, defaultLineHeight: row, documentTop: 0, hasFocus: true,
		get viewport() { return { from: 0, to: view.state.doc.length }; },
		lineBlockAt: (pos: number) => block(view.state.doc.lineAt(pos).number),
		lineBlockAtHeight: (h: number) => {
			let k = 1;
			while (k < view.state.doc.lines && h >= block(k).bottom) k++;
			return block(k);
		},
		coordsAtPos: (pos: number): { left: number; right: number; top: number; bottom: number } => {
			if (inShut(view.state.doc.lineAt(pos).number)) return view.coordsAtPos(view.state.doc.line(shut!.at).to);
			const line = view.state.doc.lineAt(pos), cols = colsOf(), rows = rowsOf(line.length), r = Math.min(Math.floor((pos - line.from) / cols), rows - 1);
			const left = (pos - line.from - r * cols) * CW * zoom, foot = block(line.number).bottom - (rows - 1 - r) * row;
			return { left, right: left, top: foot - row + 3 * zoom, bottom: foot - 3 * zoom };
		},
		requestMeasure: (m?: { read(): unknown; write(m: unknown): void }) => void (m && measures.add(m)),
		dispatch(spec: TransactionSpec | Transaction) {
			const tr = spec instanceof Transaction ? spec : view.state.update(spec);
			view.state = tr.state;
			const ops = tr.annotation(inkApplied) ? [] : tr.effects.filter((e) => e.is(inkEffect)).map((e) => e.value as InkOp);
			if (ops.every((op) => overlay.inkOpStands(op, tr.docChanged))) for (const op of ops) overlay.applyInkOp(op, tr.docChanged);
			if (told) anchors.layoutChanged(path, inlineInk.strokes(path));
			anchors.follow.layoutChanged();
			overlay.requestFollowMeasure();
			if (!held) for (const m of measures) {
				measures.delete(m);
				m.write(m.read());
			}
		},
		focus: nothing,
		contentDOM: { get clientWidth() { return wide; } },
		dom: { isConnected: true, ownerDocument: { visibilityState: "visible", defaultView: { requestAnimationFrame: () => 1, cancelAnimationFrame: nothing, setTimeout: () => 1, clearTimeout: nothing } } },
	};
	const overlay = Object.create(InkOverlayPlugin.prototype) as InstanceType<typeof InkOverlayPlugin>;
	Object.assign(overlay, {
		view, lineAnchorState: anchors, selection, filePath: () => path, fontZoom: zoom, cssScale: 1, scale: 1, pinchScaleNow: 1, pinchRefScale: null, pinchPreview: false,
		container: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 900, bottom: 900, width: 900, height: 900 }) },
		inkInputPanX: () => 0, inkInputPanY: () => 0, camera: { snapshot: { x: 0, y: 0, zoom }, screenToWorld: (x: number, y: number) => ({ x: x / zoom, y: y / zoom }) },
		endLiveGestureForHistory: nothing, scheduleRepaint: nothing, repaintPath: nothing, redrawSelectionUI: nothing, lineAnchorsMoved: nothing, followMoved: nothing, refreshStrip: nothing,
		currentIndexes: () => [], frontierCache: { invalidate: nothing }, spaceSnapshot: null, lineAnchorPassTimer: 0, lineDrawnAt: 0,
	});
	const sig = { width, fontPx: 16 * zoom, charWidth: CW * zoom };
	anchors.setSignature(sig);
	anchors.tracks(path, inlineInk.strokes(path));
	anchors.drawn(1, view.state.doc.lines);
	anchors.drawn(1, view.state.doc.lines, true, true);
	if (!again) for (const s of inlineInk.strokes(path)) anchors.anchorNew(path, s);
	instances.add(overlay);
	clean.push(() => {
		instances.delete(overlay);
		inlineInk.handleDelete(path);
	});
	const cm = view as unknown as EditorView, from = (k: number): number => view.state.doc.line(k).from;
	const ids = inlineInk.strokes(path).map((s) => s.id);
	const boxOf = (which: string[]) => {
		const boxes = which.map((id) => anchors.shownOne(inlineInk.strokes(path).find((s) => s.id === id)!)!.bbox);
		const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
		return { x, y, width: Math.max(...boxes.map((b) => b.x + b.width)) - x, height: Math.max(...boxes.map((b) => b.y + b.height)) - y };
	};
	const file = Object.assign(new TFile(), { path, name: path, basename: path.slice(0, -3), extension: "md" });
	const noteView = Object.assign(new (MarkdownView as unknown as new () => object)(), { editor: { cm: view }, file, getMode: () => "source" });
	const plugin = {
		app: { loadLocalStorage: (key: string) => (key === BLOCK_INSERT_SEEN_KEY ? true : null), vault: { getFileByPath: () => null, adapter: { list: async () => ({ files: [] }) } } },
		blockPictures: Object.create(BlockSvgWriter.prototype) as object, store: { searchFolders: () => [] }, notePageId: () => pageId,
	};
	if (again) {
		anchors.follow.setList(inlineInk.attachments(path));
		view.dispatch({});
	}
	return {
		path,
		close: () => void instances.delete(overlay),
		ties: () => inlineInk.attachments(path) as AttachmentRecord[],
		y: (id: string) => boxOf([id]).y,
		anchored: () => inlineInk.strokes(path).map((s) => [s.id, s.lineAnchor?.line, s.lineAnchor?.top]),
		words: (k: number) => (block(k).bottom - row * rowsOf(view.state.doc.line(k).length)) / zoom,
		blocks: () => Array.from({ length: view.state.doc.lines }, (_, i) => widgetsAt(from(i + 1)).map(() => i + 1)).flat(),
		async attach(which = ids, auto = true): Promise<boolean> {
			const before = inlineInk.attachments(path).length;
			if (auto) overlay.attachInBox(which, boxOf(which), { now: true, attached: nothing });
			else {
				selection.selectExactly(which);
				Object.assign(overlay, { selectionBounds: () => boxOf(which) });
				overlay.attachSelected();
				for (const m of measures) {
					measures.delete(m);
					m.write(m.read());
				}
				await Promise.resolve();
			}
			return inlineInk.attachments(path).length > before;
		},
		async pin(y0: number, y1: number): Promise<string | null> {
			inlineInk.record(path).images = [{ id: "pic", x: 20, y: y0, width: 100, height: y1 - y0, z: 0 }];
			selection.selectExactly([], ["pic"]);
			expect(overlay.attachSelected(), "premise: the picture is asked for").toBe(true);
			for (const m of measures) {
				measures.delete(m);
				m.write(m.read());
			}
			await Promise.resolve();
			const pin = inlineInk.attachments(path)[0];
			return pin ? textTie(pin)!.target.text : null;
		},
		tie(k: number, a = 0, b?: number, which = ids): void {
			const line = view.state.doc.line(k), p = inlineInk.strokes(path).find((s) => s.id === which[0])!.points[0]!, at = view.coordsAtPos(line.from + a), id = which === ids ? "att-old" : `att-${which[0]}`;
			const target = targetAt(view.state.doc.toString(), line.from + a, b === undefined ? line.to : line.from + b, b === undefined ? "paragraph" : "range");
			inlineInk.setAttachments(path, [...inlineInk.attachments(path), { v: 1, id, strokeIds: which, target, ref: { x: at.left / zoom, y: at.top / zoom }, layout: { width: sig.width, font: sig.fontPx }, probe: { id: which[0]!, x: p.x, y: p.y } }] as never, false);
			anchors.follow.setList(inlineInk.attachments(path));
			view.dispatch({});
		},
		link(): void {
			inlineInk.setAttachments(path, inlineInk.attachments(path).map((a) => ({ ...a, [NOTE_LINK]: 1 })) as never, false);
			anchors.follow.setList(inlineInk.attachments(path));
		},
		tieNewer(): void {
			inlineInk.setAttachments(path, [{ opaque: true, id: "att-newer", raw: { v: 9, id: "att-newer", strokeIds: ids, to: "words" } }] as never, false);
			anchors.follow.setList(inlineInk.attachments(path));
		},
		async insert(k: number): Promise<void> {
			view.dispatch({ selection: { anchor: from(k) } });
			await insertHandwritingBlock(plugin as never, noteView as never);
		},
		place(k: number): void {
			view.dispatch({ effects: placeDraft.of({ pageId: FIRST, from: from(k), page, draft: true }), annotations: Transaction.addToHistory.of(false) });
		},
		resize(to: number, read: boolean): void {
			[wide, held] = [to, true];
			if (read) anchors.setSignature({ ...sig, width: to });
		},
		measured(): void {
			held = false;
			anchors.setSignature({ ...sig, width: wide });
			view.dispatch({});
		},
		fold(at: number, to: number, type = BlockType.Text): void {
			shut = { at, to, type };
			view.dispatch({});
		},
		unfold(): void {
			shut = null;
			view.dispatch({});
		},
		grow(px: number): void {
			for (const k of this.blocks()) for (const w of widgetsAt(from(k))) heights.set(w.widget.pageId, px);
			view.dispatch({});
		},
		out(): void {
			for (const k of this.blocks()) for (const w of widgetsAt(from(k))) view.dispatch({ effects: dropPlaced.of(w.widget.pageId), annotations: Transaction.addToHistory.of(false) });
		},
		erase(): () => void {
			const all = [...inlineInk.strokes(path)], op = overlay.stampInkIdentity({ type: "remove", path, strokes: all, indices: all.map((_, i) => i) });
			const step = (o: InkOp): void => view.dispatch({ effects: inkEffect.of(o), annotations: Transaction.addToHistory.of(false) });
			step(op);
			return () => step(invertInkOp(op));
		},
		refuse: (answer: () => TransactionSpec[]) => void (refuse = answer),
		undo: () => undo(cm as never),
		redo: () => redo(cm as never),
		kept: () => JSON.stringify([inlineInk.attachments(path), inlineInk.strokes(path).map((s) => s.points)]),
	};
}

const above = (): InkStroke[] => [ink("a", 20, 120, 84, 118), ink("b", 90, 120, 100, 127)];

describe("a handwriting block put in under ink", () => {
	it.each([["automatic attach", true], ["the lasso's Attach", false]] as const)("ink tied by %s to the words under it stays where it is, and its words go down", async (_name, auto) => {
		const p = await pane(above());
		expect(await p.attach(undefined, auto), "premise: it is tied").toBe(true);
		expect(p.ties()[0]!.target.text, "premise: to the words under it").toContain("Second");
		const was = [p.y("a"), p.y("b")], words = p.words(8);
		await p.insert(7);
		expect(p.blocks(), "premise: the block stands on line 7").toEqual([7]);
		expect(p.words(8), "premise: the words went down").toBe(words + 60);
		expect([p.y("a"), p.y("b")]).toEqual(was);
		expect(p.ties(), "no tie is left").toEqual([]);
		p.grow(200);
		expect([p.y("a"), p.y("b")], "the block grown").toEqual(was);
	});

	it("one Undo takes the block out and gives the tie back exactly; Redo puts both back as they were", async () => {
		const p = await pane(above());
		await p.attach();
		const was = p.kept(), ys = [p.y("a"), p.y("b")];
		await p.insert(7);
		const after = p.kept();
		expect(p.undo()).toBe(true);
		expect(p.blocks()).toEqual([]);
		expect(p.kept()).toBe(was);
		expect([p.y("a"), p.y("b")]).toEqual(ys);
		expect(p.redo()).toBe(true);
		expect(p.blocks()).toEqual([7]);
		expect(p.kept()).toBe(after);
		expect([p.y("a"), p.y("b")]).toEqual(ys);
		p.undo();
		p.place(7);
		expect(p.y("a"), "tied again, it goes with its words").toBe(ys[0]! + 60);
	});

	it("two pieces of ink, each with its own tie: one Undo gives both back", async () => {
		const p = await pane(above());
		await p.attach(["a"]);
		await p.attach(["b"]);
		expect(p.ties(), "premise: two ties").toHaveLength(2);
		const was = p.kept(), ys = [p.y("a"), p.y("b")];
		await p.insert(7);
		expect(p.ties()).toEqual([]);
		expect([p.y("a"), p.y("b")]).toEqual(ys);
		p.undo();
		expect(p.blocks()).toEqual([]);
		expect(p.kept()).toBe(was);
	});

	it.each([
		["refused", () => []],
		["failed", () => { throw new Error("another extension failed"); }],
	] as [string, () => TransactionSpec[]][])("a block whose step is %s by another extension of the editor leaves every tie as it was", async (_name, answer) => {
		const p = await pane(above());
		await p.attach();
		const was = p.kept();
		p.refuse(answer);
		await p.insert(7);
		expect(p.blocks(), "premise: no block").toEqual([]);
		expect(p.kept()).toBe(was);
	});

	it("a second block at the same place, and one right over the words", async () => {
		for (const at of [7, 8]) {
			const p = await pane(above());
			await p.attach();
			const was = p.y("a");
			await p.insert(7);
			if (at === 7) await p.insert(7);
			else p.place(8);
			expect(p.blocks()).toEqual([7, at]);
			expect(p.y("a")).toBe(was);
		}
	});

	it("ink whose middle is at the block's place or under it goes down with its words", async () => {
		const p = await pane([ink("a", 20, 120, 112, 132)]);
		await p.attach();
		const was = p.y("a");
		await p.insert(7);
		expect(p.ties()).toHaveLength(1);
		expect(p.y("a")).toBe(was + 60);
	});

	it.each([["a bracket that ends 4 px into their row is let go", 143.5, 0], ["one that ends 6 px into it goes with them", 145.5, 60]])("ink from above the block down to its words: %s", async (_name, foot, moves) => {
		const p = await pane([ink("a", 20, 40, 84, foot)]);
		p.tie(8);
		const was = p.y("a");
		await p.insert(7);
		expect(p.ties()).toHaveLength(moves ? 1 : 0);
		expect(p.y("a")).toBe(was + moves);
	});

	it("a group goes as one: one stroke down to the words keeps all of it", async () => {
		const p = await pane([ink("a", 20, 120, 60, 80), ink("b", 60, 70, 84, 150)]);
		p.tie(8);
		const was = [p.y("a"), p.y("b")];
		await p.insert(7);
		expect([p.y("a"), p.y("b")]).toEqual(was.map((y) => y + 60));
	});

	it.each([
		["two pieces of one line, 5 px apart in height: both stay", [[100, 136], [105, 141]], [0, 0]],
		["two rows of writing, tails of the upper one in the lower one: the lower one goes", [[92, 124], [118, 142]], [0, 60]],
		["a tall bracket beside two rows: the lower row goes", [[84, 138], [90, 110], [122, 140]], [0, 0, 60]],
		["the second piece comes down to the words: it goes, the first one stays", [[100, 136], [105, 150]], [0, 60]],
		["a third piece, beside the second one only: it goes", [[100, 130], [112, 142], [118, 144]], [0, 0, 60]],
		["an underline and a full stop just under the place: they stay with their word", [[96, 117], [121, 123], [119, 122]], [0, 0, 0]],
		["a mark that ends more than half a row under the place: it goes", [[96, 117], [128, 131]], [0, 60]],
		["the next written line, from 2 px under the place: it goes, the underline of the line over it stays", [[96, 117], [121, 123], [122, 135]], [0, 0, 60]],
	] as [string, number[][], number[]][])("the block's place in the middle of writing in pieces: %s", async (_name, pieces, moves) => {
		const ids = pieces.map((_, i) => `piece-${i}`), p = await pane(pieces.map(([y0, y1], i) => ink(ids[i]!, 20 + 70 * i, 80 + 70 * i, y0!, y1!)));
		for (const id of ids) expect(await p.attach([id]), "premise: a tie of its own").toBe(true);
		expect(p.ties().every((a) => a.target.text.includes("Second")), "premise: to the words under the place").toBe(true);
		const ties = () => [...p.ties()].sort((a, b) => (a.id < b.id ? -1 : 1)), was = ids.map((id) => p.y(id)), tied = ties();
		await p.insert(7);
		expect(ids.map((id, i) => p.y(id) - was[i]!)).toEqual(moves);
		expect(p.ties().map((a) => a.strokeIds)).toEqual(ids.filter((_, i) => moves[i]! > 0).map((id) => [id]));
		p.undo();
		expect(ids.map((id) => p.y(id)), "after Undo").toEqual(was);
		expect(ties(), "after Undo").toEqual(tied);
	});

	it("ink tied to words over the block keeps its tie and its place", async () => {
		const p = await pane([ink("a", 20, 120, 42, 45)]);
		p.tie(2);
		const was = p.kept(), y = p.y("a");
		await p.insert(3);
		expect(p.blocks()).toEqual([3]);
		expect(p.kept()).toBe(was);
		expect(p.y("a")).toBe(y);
	});

	it("ink far over the place, tied to words that stand over it too, keeps its tie", async () => {
		const p = await pane([ink("a", 20, 60, 2, 22)]);
		p.tie(2);
		const was = p.kept(), y = p.y("a");
		await p.insert(7);
		expect(p.blocks()).toEqual([7]);
		expect(p.kept()).toBe(was);
		expect(p.y("a")).toBe(y);
	});

	it("ink written over the place and shown under it goes down with its words", async () => {
		const p = await pane([ink("a", 20, 60, 116, 138)]);
		p.tie(8);
		p.place(3);
		const was = p.y("a");
		expect(was, "premise: a block over it moved it").toBeGreaterThan(170);
		await p.insert(7);
		expect(p.blocks()).toEqual([3, 7]);
		expect(p.ties()).toHaveLength(1);
		expect(p.y("a")).toBe(was + 60);
	});

	it("a circle on a word, erased when the block goes in: Undo in the other pane brings it back on its word", async () => {
		const p = await pane([ink("a", 20, 60, 138, 158)]);
		p.tie(8, 0, 6);
		const off = p.y("a") - p.words(8), back = p.erase();
		expect(p.ties(), "premise: the tie waits for its ink").toHaveLength(1);
		await p.insert(7);
		expect(p.blocks()).toEqual([7]);
		back();
		expect(p.ties()).toHaveLength(1);
		expect(p.y("a") - p.words(8)).toBe(off);
	});

	it.each([0.6, 1, 2])("words on the third row of their paragraph, the text %s times its size: that row says whether the ink reaches them", async (zoom) => {
		for (const [foot, moves] of [[203.5, 0], [205.5, 60]] as const) {
			const p = await pane([ink("a", 20, 60, 24, foot)], { lines: ["First.", "", "", "", "", "", "", "", LONG], zoom }), at = 2 * Math.floor(640 / (CW * zoom)) + 4;
			p.tie(9, at, at + 6);
			const was = p.y("a");
			await p.insert(8);
			expect(p.blocks()).toEqual([8]);
			expect(p.ties(), `the foot at ${foot}`).toHaveLength(moves ? 1 : 0);
			expect(p.y("a") - was, `the foot at ${foot}`).toBeCloseTo(moves, 6);
		}
	});

	it.each([["on a line over the closed heading", 2, 2], ["on the closed heading itself", 3, 4]])("ink tied to words in a closed section keeps its tie, the cursor %s", async (_name, caret, at) => {
		const p = await pane([ink("a", 20, 120, 82, 138)], { lines: ["Intro words.", "", "## Plan", "", "", "", "", "Paragraph words.", "", "Last."] });
		p.tie(8);
		const was = p.kept(), off = p.y("a") - p.words(8);
		p.fold(3, 8);
		expect(p.y("a"), "premise: shown up at the heading").toBeLessThan(0);
		await p.insert(caret);
		expect(p.blocks()).toEqual([at]);
		expect(p.kept()).toBe(was);
		p.unfold();
		expect(p.y("a") - p.words(8), "the section opened again").toBe(off);
	});

	it("words in a drawn callout are no closed section: ink over the block is let go", async () => {
		const p = await pane([ink("a", 20, 120, 42, 58)], { lines: ["Intro words.", "", "", "", "> [!note] Plans", "> The first line.", "> The second line.", "", "Last."] });
		p.tie(7);
		p.fold(5, 7, BlockType.WidgetRange);
		const was = p.y("a");
		await p.insert(4);
		expect(p.blocks()).toEqual([4]);
		expect(p.ties()).toEqual([]);
		expect(p.y("a")).toBe(was);
	});

	const WRAPS = [LONG, "", "", "", "", "", "", "Second paragraph here."];

	it("ink tied at another text width keeps its tie, so it stands at its words when the note is that wide again", async () => {
		const wide = await pane([ink("a", 20, 120, 144, 187)], { lines: WRAPS });
		expect(await wide.attach(), "premise: tied").toBe(true);
		const was = wide.kept(), off = wide.y("a") - wide.words(8), words = wide.words(8);
		wide.close();
		const narrow = await pane([], { lines: WRAPS, width: 320, again: wide.path });
		expect([narrow.words(8), narrow.y("a") - narrow.words(8)], "premise: the ink went down with its words").toEqual([words + 80, off]);
		await narrow.insert(7);
		expect(narrow.blocks()).toEqual([7]);
		expect(narrow.kept()).toBe(was);
		narrow.close();
		const back = await pane([], { lines: WRAPS, again: wide.path });
		back.place(7);
		expect(back.words(8)).toBe(words + 60);
		expect(back.y("a") - back.words(8)).toBe(off);
	});

	it.each([0.6, 1, 2])("ink tied at the same width, the text now %s times that size: let go as before", async (zoom) => {
		const first = await pane([ink("a", 20, 120, 144, 187)], { lines: WRAPS });
		await first.attach();
		first.close();
		const p = await pane([], { lines: WRAPS, zoom, width: 640 * zoom, again: first.path }), y = p.y("a");
		await p.insert(7);
		expect(p.blocks()).toEqual([7]);
		expect(p.ties()).toEqual([]);
		expect(p.y("a")).toBeCloseTo(y, 6);
	});

	async function oneLine(lines: string[], words: number, lift: number, there: { width?: number; zoom?: number }) {
		const first = await pane([ink("a", 20, 80, words - 56, words - 13), ink("b", 90, 150, words + lift - 56, words + lift - 13)], { lines });
		expect(await first.attach(["a"]), "premise: tied").toBe(true);
		first.close();
		const second = await pane([], { lines, ...there, again: first.path });
		expect(second.y("a"), "premise: the two words stand side by side").toBeCloseTo(second.y("b"), 6);
		expect(await second.attach(["b"]), "premise: tied").toBe(true);
		return second;
	}
	const TWO_PANES: [string, string[], number, number, { width?: number; zoom?: number }, number][] = [
		["a pane half as wide, where the text wraps more", WRAPS, 200, 80, { width: 320 }, 60],
		["a pane half as wide, where the text wraps no more", LINES, 140, 0, { width: 320 }, 0],
		["larger text in a pane as wide", LINES, 140, 0, { zoom: 1.25 }, 60],
	];
	it.each(TWO_PANES.flatMap(([name, ...r]) => [[name, "there", ...r], [name, "back in the first pane", ...r]] as const))("one written line, its second word tied in %s, the insert %s: whole", async (_name, where, lines, words, lift, there, moves) => {
		const second = await oneLine(lines, words, lift, there), wrote = second.y("b") - second.words(8), again = second.path;
		const level = (p: typeof second): void => expect(p.y("a"), "side by side").toBeCloseTo(p.y("b"), 6);
		let p = second;
		if (where !== "there") {
			second.close();
			p = await pane([], { lines, again });
		}
		const was = [p.y("a"), p.y("b")], ties = () => [...p.ties()].sort((a, b) => (a.id < b.id ? -1 : 1)), tied = ties();
		await p.insert(7);
		expect(p.blocks()).toEqual([7]);
		for (const [i, id] of ["a", "b"].entries()) expect(p.y(id) - was[i]!, `word ${i + 1}`).toBeCloseTo(moves, 6);
		expect(p.ties()).toHaveLength(moves ? 2 : 0);
		p.undo();
		for (const [i, id] of ["a", "b"].entries()) expect(p.y(id), "after Undo").toBeCloseTo(was[i]!, 6);
		expect(ties(), "after Undo").toEqual(tied);
		p.redo();
		p.close();
		const other = await pane([], { lines, ...(where === "there" ? {} : there), again });
		other.place(7);
		level(other);
		if (moves) expect(other.y("a") - other.words(8), "at its words in the other pane").toBeCloseTo(wrote, 6);
	});

	it.each([["its new width not read yet", false], ["its words not read again yet", true]])("one written line tied in two panes, the insert right as the pane is made half as wide, %s: whole", async (_name, read) => {
		const second = await oneLine(WRAPS, 200, 80, { width: 320 }), wrote = second.y("b") - second.words(8);
		second.close();
		const p = await pane([], { lines: WRAPS, again: second.path });
		p.resize(320, read);
		await p.insert(7);
		p.measured();
		expect(p.ties()).toHaveLength(2);
		expect(["a", "b"].map((id) => p.y(id) - p.words(8))).toEqual([wrote, wrote]);
	});

	it.each([
		["a line of three words that goes down to the right, its first word tied in the wide pane: all three go down", [[205, 245, "wide"], [220, 260, "here"], [235, 275, "here"]], [60, 60, 60]],
		["a line of three words that goes down to the right, its last word tied in the wide pane: all three go down", [[205, 245, "here"], [220, 260, "here"], [235, 275, "wide"]], [60, 60, 60]],
		["two lines, the upper one tied in the wide pane: both go down", [[190, 218, "wide"], [224, 252, "here"]], [60, 60]],
		["two lines, the lower one tied in the wide pane: the upper one stays", [[190, 218, "here"], [224, 252, "wide"]], [0, 60]],
		["three lines, the middle one tied in the wide pane: the first one stays, the last one goes with it", [[156, 184, "here"], [190, 218, "wide"], [224, 252, "here"]], [0, 60, 60]],
		["two tight lines whose letters touch, a word of the lower one tied in the wide pane: the upper one stays", [[190, 224, "here"], [218, 252, "wide"], [214, 248, "here"]], [0, 60, 60]],
	] as [string, [number, number, "wide" | "here"][], number[]][])("writing over the block, tied in two panes: %s", async (_name, pieces, moves) => {
		const ids = pieces.map((_, i) => `piece-${i}`), tiedIn = (which: string): string[] => ids.filter((_, i) => pieces[i]![2] === which);
		const wide = await pane(pieces.map(([y0, y1, at], i) => ink(ids[i]!, 20 + 70 * i, 80 + 70 * i, y0 - (at === "wide" ? 80 : 0), y1 - (at === "wide" ? 80 : 0))), { lines: WRAPS });
		for (const id of tiedIn("wide")) wide.tie(8, 0, undefined, [id]);
		wide.close();
		const p = await pane([], { lines: WRAPS, width: 320, again: wide.path });
		for (const id of tiedIn("here")) p.tie(8, 0, undefined, [id]);
		const was = ids.map((id) => p.y(id)), ties = () => [...p.ties()].sort((a, b) => (a.id < b.id ? -1 : 1)), tied = ties();
		expect(was.map((y) => y - was[0]!), "premise: they stand as written").toEqual(pieces.map(([y0]) => y0 - pieces[0]![0]));
		await p.insert(7);
		expect(p.blocks()).toEqual([7]);
		expect(ids.map((id, i) => p.y(id) - was[i]!)).toEqual(moves);
		expect(ties().map((a) => a.strokeIds)).toEqual(ids.filter((_, i) => moves[i]! > 0).map((id) => [id]));
		p.undo();
		expect(ids.map((id) => p.y(id)), "after Undo").toEqual(was);
		expect(ties(), "after Undo").toEqual(tied);
	});

	it("ink of a closed section shown beside ink over the block does not hold that ink back", async () => {
		const p = await pane([ink("in", 20, 80, 104, 138), ink("over", 90, 150, 24, 58)], { lines: ["Intro words.", "", "", "", "## Plan", "", "", "", "Words in it.", "", "Last."] });
		p.tie(9, 0, undefined, ["in"]);
		p.tie(5, 0, undefined, ["over"]);
		const off = p.y("in") - p.words(9);
		p.fold(5, 9);
		const was = p.y("over");
		expect(p.y("in"), "premise: side by side").toBe(was);
		await p.insert(4);
		expect(p.ties().map((a) => a.id)).toEqual(["att-in"]);
		expect(p.y("over")).toBe(was);
		p.unfold();
		expect(p.y("in") - p.words(9)).toBe(off);
	});

	it("ink linked to a note is let go like any other; one Undo gives the tie and the link back", async () => {
		const p = await pane(above(), { lines: [...LINES.slice(0, 7), "Second paragraph here, see [[Plans]]", "", "Third paragraph."] });
		await p.attach();
		p.link();
		expect(p.ties().map(targetsNote), "premise: a note link").toEqual([true]);
		const was = p.kept(), y = p.y("a");
		await p.insert(7);
		expect(p.blocks()).toEqual([7]);
		expect([p.ties(), p.y("a")]).toEqual([[], y]);
		p.undo();
		expect(p.blocks()).toEqual([]);
		expect(p.kept()).toBe(was);
		expect(p.ties().map(targetsNote), "after Undo").toEqual([true]);
		expect(p.y("a"), "after Undo").toBe(y);
	});

	it.each([["no other block in the note", false], ["another block further down", true]])("Undo of the insert gives each stroke the place it had saved on its line: %s", async (_name, other) => {
		const p = await pane([ink("circle", 20, 60, 130, 158), ink("dot", 80, 90, 122, 124)], { told: true });
		for (const id of ["circle", "dot"]) expect(await p.attach([id]), "premise: tied").toBe(true);
		if (other) p.place(10);
		const was = p.anchored(), kept = p.kept();
		await p.insert(7);
		expect(p.ties().map((a) => a.strokeIds), "premise: the circle went with its words, the dot stayed").toEqual([["circle"]]);
		p.undo();
		expect(p.blocks()).toEqual(other ? [10] : []);
		expect(p.kept()).toBe(kept);
		expect(p.anchored()).toEqual(was);
	});

	it("a tie this version cannot read stays in the note as it is, and the block goes in", async () => {
		const p = await pane(above());
		p.tieNewer();
		const was = p.kept();
		await p.insert(7);
		expect(p.blocks()).toEqual([7]);
		expect(p.kept()).toBe(was);
	});

	it("ink shown away from where it was written stays where it is shown", async () => {
		const p = await pane(above());
		await p.attach();
		p.place(3);
		const was = p.y("a");
		expect(was, "premise: a block over it moved it").toBeGreaterThan(130);
		await p.insert(7);
		expect(p.ties()).toEqual([]);
		expect(p.y("a")).toBe(was);
	});

	it("in a note at one and a half times its text size", async () => {
		const p = await pane(above(), { zoom: 1.5 });
		expect(await p.attach(), "premise: tied").toBe(true);
		const was = p.y("a");
		await p.insert(7);
		expect(p.blocks()).toEqual([7]);
		expect(p.ties()).toEqual([]);
		expect(p.y("a")).toBe(was);
	});
});

describe("a handwriting block that is there first", () => {
	const tiedTo = async (at: number, strokes: InkStroke[], auto: boolean, lines?: string[], tall = 60): Promise<string | null> => {
		const p = await pane(strokes, { lines });
		p.place(at);
		p.grow(tall);
		await p.attach(undefined, auto);
		return p.ties()[0]?.target.text ?? null;
	};

	describe.each([["automatic", true], ["the lasso's Attach", false]] as const)("%s", (_name, auto) => {
		it.each([["right over the words", 8, 122, 136, 60], ["over the blank line over them", 7, 102, 116, 10], ["its tail 6 px over the block's top", 8, 122, 146, 60]])("ink over the block is not tied through it to the words under it: %s", async (_where, at, y0, y1, tall) => {
			expect(await tiedTo(at, [ink("a", 20, 120, y0, y1)], auto, undefined, tall)).toBeNull();
		});

		it("words over the ink, in reach and further away than the ones behind the block, are its words", async () => {
			expect(await tiedTo(4, [ink("a", 20, 120, 44, 57)], auto, ["First paragraph.", "", "", "Second paragraph here."])).toContain("First");
		});

		it("ink under the block is not tied through it to the words over it", async () => {
			expect(await tiedTo(3, [ink("a", 20, 120, 73, 87)], auto, undefined, 30)).toBeNull();
		});

		it("ink that lies on the block, short of the words under it, is not tied to them", async () => {
			expect(await tiedTo(8, [ink("a", 20, 120, 150, 180)], auto)).toBeNull();
		});

		it("no block between them: the words within two rows, over or under, as before", async () => {
			expect(await tiedTo(3, [ink("a", 20, 120, 182, 196)], auto), "a block further up").toContain("Second");
			expect(await tiedTo(9, [ink("a", 20, 120, 122, 136)], auto), "a block under the words").toContain("Second");
			expect(await tiedTo(8, [ink("a", 20, 120, 204, 216)], auto), "on the words' own row under a block").toContain("Second");
		});
	});

	describe("a picture, the lasso's Attach", () => {
		const pinnedTo = async (at: number, y0: number, y1: number, tall = 60): Promise<string | null> => {
			const p = await pane([]);
			p.place(at);
			p.grow(tall);
			return p.pin(y0, y1);
		};

		it.each([["its top edge on the blank line over the block", 125, 190], ["wholly on the block", 145, 195]])("on a block that stands right over the words, it is not tied through it to them: %s", async (_where, y0, y1) => {
			expect(await pinnedTo(8, y0, y1)).toBeNull();
		});

		it("on a block with a blank line between it and the words under it, it is not tied through it to them", async () => {
			expect(await pinnedTo(7, 125, 145, 30)).toBeNull();
		});

		it.each([["on the block", 45, 65], ["on the blank line under it", 73, 87]])("words over the block, a blank line under it, it is not tied through it to them: %s", async (_where, y0, y1) => {
			expect(await pinnedTo(3, y0, y1, 30)).toBeNull();
		});

		it("its foot on the words under the block, or its top edge on the words over it: they are its words", async () => {
			expect(await pinnedTo(8, 145, 212), "the foot").toContain("Second");
			expect(await pinnedTo(3, 30, 65, 30), "the top edge").toContain("second line");
		});
	});
});
