import { beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Text, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { BlockType, type ViewUpdate } from "@codemirror/view";
import { history, redo, undo, undoDepth } from "@codemirror/commands";

const notices: string[] = [];
const picks = vi.hoisted(() => ({ open: [] as { sourcePath: string; resolve(file: unknown): void }[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	const { StateField } = await import("@codemirror/state");
	const editorInfoField = StateField.define<unknown>({ create: () => null, update: (value) => value });
	return { ...actual, editorInfoField, Notice: class { constructor(message: string) { notices.push(message); } } };
});
vi.mock("../commands/LassoLinkPicker", () => ({
	pickLinkTarget: (_app: unknown, sourcePath: string) => new Promise((resolve) => void picks.open.push({ sourcePath, resolve })),
}));

import { TFile, editorInfoField } from "obsidian";
import { InkOverlayPlugin } from "./InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport, type InkOp } from "./InkHistory";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, takeAnchor, type LineLayout } from "./LineAnchor";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { SelectionModel } from "../objects/SelectionModel";
import { resolveAttachments, targetsNote, type AttachmentRecord } from "./InkAttachments";
import { LINK_STRINGS, lineLinkRefusal, linkColumns, linkInsertPoint, recordLinkRename, resolveLinkTarget } from "./LassoLink";

const CW = 14, LH = 40, FH = 26, COLS = 30;
const SIG = { width: COLS * CW, fontPx: 26, charWidth: CW };
const ROOMY = "short line", TIGHT = "the quick brown fox jumps";
const TARGET = Object.assign(Object.create(TFile.prototype), { path: "Target.md", name: "Target.md", basename: "Target", extension: "md" }) as TFile;
const LINK = "[[Target]]";

type Answer = "linked" | "refused" | "cancelled";
type Linking = { linkSelected(): Promise<Answer> | null };
type Measure = { key?: unknown; read: () => unknown; write: (m: unknown) => void };

function rowsOf(text: string): { start: number; end: number }[] {
	const rows: { start: number; end: number }[] = [];
	let start = 0;
	for (const m of text.matchAll(/\S+\s*/g)) {
		const at = m.index!, len = m[0].trimEnd().length;
		if (at > start && at - start + len > COLS) {
			rows.push({ start, end: at });
			start = at;
		}
	}
	rows.push({ start, end: text.length });
	return rows;
}

const xAt = (text: string, start: number, o: number) => {
	let x = 0;
	for (let i = start; i < o; i++) x += text[i] === "W" ? 2 * CW : CW;
	return x;
};

type RigFont = { em: (ch: string) => number; canvas?: "none" | "zero"; charWidth?: number };
function fontDom(font: RigFont, fz: number) {
	const size = (CW * fz) / 0.44;
	const LINE = { fontStyle: "normal", fontWeight: "400", fontSize: `${size}px`, fontFamily: "system-ui" };
	const CONTENT = { ...LINE, fontFamily: "serif" };
	const lineFont = `${LINE.fontStyle} ${LINE.fontWeight} ${LINE.fontSize} ${LINE.fontFamily}`;
	const ctx = {
		font: "10px sans-serif",
		measureText: (s: string) => ({ width: font.canvas === "zero" ? 0 : [...s].reduce((w, ch) => w + (ctx.font === lineFont ? font.em(ch) : 0.44) * size, 0) }),
	};
	const doc = {
		defaultView: {
			getComputedStyle: (el: unknown) => (el === lineEl ? LINE : CONTENT),
			createEl: () => ({ getContext: () => (font.canvas === "none" ? null : ctx) }),
		},
	};
	const lineEl: { nodeType: number; ownerDocument: typeof doc; closest(sel: string): unknown } = {
		nodeType: 1, ownerDocument: doc, closest: (sel: string) => (sel === ".cm-line" ? lineEl : null),
	};
	const text = { nodeType: 3, parentElement: lineEl, ownerDocument: doc };
	return { contentDOM: { nodeType: 1, ownerDocument: doc }, domAtPos: () => ({ node: text, offset: 0 }) };
}

function strokeOf(id: string, pts: [number, number][]): InkStroke {
	const points = pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

const loop = (id: string, x0: number, x1: number, y0: number, y1: number) =>
	strokeOf(id, [[x0, (y0 + y1) / 2], [(x0 + x1) / 2, y0], [x1, (y0 + y1) / 2], [(x0 + x1) / 2, y1], [x0 + 2, (y0 + y1) / 2]]);

const X = (c: number) => c * CW;
const around = (id: string, c0: number, c1: number, top: number) => loop(id, X(c0) - 4, X(c1) + 4, top + 4, top + 36);
const under = (id: string, c0: number, c1: number, top: number) => strokeOf(id, [[X(c0), top + 33], [(X(c0) + X(c1)) / 2, top + 34], [X(c1), top + 33]]);

function rig(path: string, lines: string[], strokes: InkStroke[], fz = 1, font?: RigFont) {
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
	rec.attachments = undefined as unknown as typeof rec.attachments;
	rec.strokes = strokes;
	let persists = 0;
	Object.defineProperty(inlineInk, "persist", { value: () => void persists++, configurable: true });
	const note = Object.assign(Object.create(TFile.prototype), { path, name: path, basename: path.replace(/\.md$/, ""), extension: "md" }) as TFile;
	const app = {
		workspace: { openLinkText: vi.fn(), getActiveFile: () => note },
		fileManager: { generateMarkdownLink: vi.fn((file: TFile) => `[[${file.basename}]]`) },
		vault: {
			getAbstractFileByPath: (p: string) => (p === path ? note : p === TARGET.path ? TARGET : null),
			getMarkdownFiles: () => [note, TARGET],
		},
		metadataCache: { getFirstLinkpathDest: () => null },
	};
	let state = EditorState.create({
		doc: lines.join("\n"),
		extensions: [history(), inkHistorySupport(), editorInfoField.init(() => ({ app, file: note, editor: {} }) as never)],
	});
	const rowsAt = (n: number) => rowsOf(state.doc.line(n).text);
	const heightOf = (n: number) => rowsAt(n).length * LH * fz;
	const topOf = (n: number) => {
		let top = 0;
		for (let i = 1; i < n; i++) top += heightOf(i);
		return top;
	};
	const blockOf = (n: number) => {
		const line = state.doc.line(n), top = topOf(n);
		return { from: line.from, to: line.to, top, bottom: top + heightOf(n), height: heightOf(n), type: BlockType.Text };
	};
	const layout = (): LineLayout => ({ lines: state.doc.lines, lineText: (n) => state.doc.line(n).text, lineTop: (n) => topOf(n), pxPerWorld: fz });
	const anchors = new LineAnchors(layout);
	const charWidth = font?.charWidth ?? SIG.charWidth;
	anchors.setSignature(fz === 1 && charWidth === SIG.charWidth ? SIG : { width: SIG.width * fz, fontPx: SIG.fontPx * fz, charWidth: charWidth * fz });
	anchors.drawn(1, state.doc.lines);
	anchors.drawn(1, state.doc.lines, true, true);
	const selection = new SelectionModel();
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const sent: Transaction[] = [];
	const queue: Measure[] = [];
	const noop = () => {};
	const dispatch = (...input: (Transaction | TransactionSpec)[]) => {
		const first = input[0];
		const tr = first instanceof Transaction ? first : state.update(...(input as TransactionSpec[]));
		const startState = state;
		state = tr.state;
		sent.push(tr);
		if (!tr.annotation(inkApplied)) {
			const ops = tr.effects.filter((e) => e.is(inkEffect)).map((e) => e.value as InkOp);
			if (ops.length < 2 || ops.every((op) => overlay.inkOpStands(op, tr.docChanged))) for (const op of ops) overlay.applyInkOp(op, tr.docChanged);
		}
		if (tr.docChanged) {
			if (path === "origin-picker.md") {
				Object.assign(overlay, { lineWindowMeasure: { key: {}, read: () => null, write: () => overlay.lineWindowMeasured() } });
				overlay.updateLineAnchors({
					view, transactions: [tr], changes: tr.changes, startState, state, docChanged: true, geometryChanged: true,
				} as unknown as ViewUpdate);
				return;
			}
			overlay.followDocChanged(path, { changes: tr.changes, startState, state, docChanged: true } as unknown as ViewUpdate);
			overlay.requestFollowMeasure();
		}
	};
	const view = {
		scaleX: 1,
		scaleY: 1,
		defaultLineHeight: LH * fz,
		get state() { return state; },
		get viewport() { return { from: 0, to: state.doc.length }; },
		lineBlockAt: (pos: number) => blockOf(state.doc.lineAt(pos).number),
		lineBlockAtHeight: (h: number) => {
			for (let n = 1; n <= state.doc.lines; n++) if (h < blockOf(n).bottom || n === state.doc.lines) return blockOf(n);
			return blockOf(1);
		},
		coordsAtPos: (pos: number, side: -1 | 1 = 1) => {
			const line = state.doc.lineAt(pos), o = pos - line.from, rows = rowsAt(line.number);
			let r = 0;
			if (side < 0) while (r < rows.length - 1 && o > rows[r]!.end) r++;
			else while (r < rows.length - 1 && o >= rows[r + 1]!.start) r++;
			const left = xAt(line.text, rows[r]!.start, o) * fz, top = topOf(line.number) + (r * LH + (LH - FH) / 2) * fz;
			return { left, right: left, top, bottom: top + FH * fz };
		},
		requestMeasure: (req: Measure) => {
			const i = req.key === undefined ? -1 : queue.findIndex((q) => q.key === req.key);
			if (i >= 0) queue[i] = req;
			else queue.push(req);
		},
		dispatch,
		hasFocus: true,
		focus: noop,
		dom: { isConnected: true, ownerDocument: { defaultView: { requestAnimationFrame: () => 1, cancelAnimationFrame: noop } } },
		...(font ? fontDom(font, fz) : {}),
	};
	Object.assign(overlay, {
		lineAnchorState: anchors,
		view,
		container: { getBoundingClientRect: () => ({ left: 0, top: 0, right: SIG.width * fz, bottom: 900, width: SIG.width * fz, height: 900 }) },
		inkInputPanX: () => 0,
		inkInputPanY: () => 0,
		pinchScaleNow: 1,
		pinchRefScale: null,
		pinchPreview: false,
		cssScale: 1,
		scale: 1,
		fontZoom: fz,
		camera: { snapshot: { x: 0, y: 0, zoom: fz }, screenToWorld: (x: number, y: number) => ({ x: x / fz, y: y / fz }) },
		filePath: () => path,
		strokesHere: () => anchors.strokesFor(path, inlineInk.strokes(path)),
		endLiveGestureForHistory: noop,
		scheduleRepaint: noop,
		repaintPath: noop,
		redrawSelectionUI: noop,
		lineAnchorsMoved: noop,
		followMoved: noop,
		adoptStoredFontRef: noop,
		currentIndexes: () => [],
		frontierCache: { invalidate: noop },
		spaceSnapshot: null,
		selection,
		lineAnchorPassTimer: 0,
		lineDrawnAt: 0,
		frame: { end: noop, begin: noop, locked: false },
		damage: { addRect: noop },
		refreshStrip: noop,
	});
	Object.assign(overlay.winRef, { setTimeout: () => 1, clearTimeout() {} });
	let betweenReadAndWrite: (() => void) | null = null;
	const cycle = () => {
		for (let round = 0; round < 10 && queue.length > 0; round++) {
			const now = queue.splice(0), reads = now.map((q) => q.read());
			const between = betweenReadAndWrite;
			betweenReadAndWrite = null;
			between?.();
			now.forEach((q, i) => q.write(reads[i]));
		}
	};
	const flush = async () => {
		for (let i = 0; i < 6; i++) {
			cycle();
			for (let tick = 0; tick < 20; tick++) await Promise.resolve();
		}
		cycle();
	};
	const strokeById = (id: string) => inlineInk.strokes(path).find((s) => s.id === id);
	const link = (ids: string[]): Promise<Answer> | null => {
		selection.selectExactly(ids);
		return (overlay as unknown as Linking).linkSelected();
	};
	const shown = (id: string) => {
		overlay.attachedGroups(path);
		const p = anchors.shownOf(strokeById(id)!).points[0]!;
		return { x: p.x, y: p.y };
	};
	const lineUnder = (id: string) => {
		overlay.attachedGroups(path);
		const b = anchors.shownOf(strokeById(id)!).bbox;
		return state.doc.lineAt(view.lineBlockAtHeight((b.y + b.height / 2) * fz).from).number;
	};
	const attach = async (ids: string[]) => {
		selection.selectExactly(ids);
		expect(overlay.attachSelected(), "premise: Attach is offered").toBe(true);
		await flush();
		const list = inlineInk.attachments(path);
		expect(list, "premise: Attach made one record").toHaveLength(1);
		return list[0] as AttachmentRecord;
	};
	return {
		path, overlay, anchors, selection, link, attach, flush, shown, lineUnder, strokeById, dispatch,
		depth: () => undoDepth(state),
		run: (c: StateCommand) => c({ state, dispatch }),
		quiet: (from: number, insert: string) => dispatch({ changes: { from, insert }, annotations: Transaction.addToHistory.of(false) }),
		sent: () => [...sent],
		type: (from: number, insert: string) => dispatch({ changes: { from, insert }, userEvent: "input.type" }),
		remove: (id: string) => void (rec.strokes = rec.strokes.filter((s) => s.id !== id)),
		beforeNextWrite: (f: () => void) => void (betweenReadAndWrite = f),
		text: () => state.doc.toString(),
		line: (n: number) => state.doc.line(n).text,
		lineRange: (n: number) => ({ from: state.doc.line(n).from, to: state.doc.line(n).to }),
		writes: () => ({ dispatches: sent.length, persists }),
	};
}

type Rig = ReturnType<typeof rig>;

function choose(file: TFile | null): void {
	const open = picks.open.shift();
	expect(open, "the picker is open").toBeDefined();
	open!.resolve(file);
}

async function linkTo(r: Rig, ids: string[], file: TFile | null = TARGET, whileOpen?: () => void): Promise<Answer> {
	const p = r.link(ids);
	expect(p, "the link is offered for this selection").not.toBeNull();
	await r.flush();
	whileOpen?.();
	await r.flush();
	choose(file);
	await r.flush();
	return await p!;
}

const groupOf = (path: string, id: string) =>
	inlineInk.attachments(path).find((a) => (a as AttachmentRecord).strokeIds?.includes(id)) as AttachmentRecord | undefined;

function reopened(path: string, text: string): AttachmentRecord[] {
	const page = { ...emptyPage(`page-${path}`), strokes: [...inlineInk.strokes(path)], attachments: [...inlineInk.attachments(path)] };
	const back = parsePage(serializePage(page), page.pageId).data;
	return resolveAttachments(back.attachments ?? [], text).list as AttachmentRecord[];
}

const placeOf = (a: AttachmentRecord | undefined) => (a ? { from: a.target.from, to: a.target.to, ref: { x: a.ref.x, y: a.ref.y } } : null);

function chromeRig(path: string) {
	const doc = Text.of(Array.from({ length: 40 }, (_, i) => `line ${i + 1} words`));
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
	rec.attachments = undefined as unknown as typeof rec.attachments;
	rec.strokes = [strokeOf("free", [[600, 209], [604, 211], [608, 209], [612, 211]])];
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	const layout = (): LineLayout => ({ lines: doc.lines, lineText: (n) => doc.line(n).text, lineTop: (n) => (n - 1) * 40, pxPerWorld: 1 });
	const anchors = new LineAnchors(layout);
	anchors.setSignature({ width: 892, fontPx: 26, charWidth: 14 });
	anchors.drawn(1, doc.lines);
	anchors.drawn(1, doc.lines, true, true);
	anchors.strokesFor(path, inlineInk.strokes(path));
	anchors.follow.setList(inlineInk.attachments(path), new Map());
	const calls: string[] = [];
	const known: Record<string, unknown> = {
		inlineGrid: null,
		restoreFullSurface: () => void calls.push("full"),
		drawAttachButton: (_c: unknown, _b: unknown, attached: boolean) => void calls.push(`button ${attached ? "attached" : "loose"}`),
		clearAll: () => void calls.push("clear"),
		prepareLive: () => void calls.push("live"),
		drawLasso: () => void calls.push("lasso"),
		drawHead: () => void calls.push("head"),
		drawSelectionBox: () => void calls.push("box"),
		drawGroupTag: () => void calls.push("tag"),
		drawAttachPin: () => {},
	};
	const tail = new Proxy(known, {
		get: (t, k) => (k in t ? t[k as string] : typeof k === "string" && k.startsWith("draw") ? () => void calls.push(k) : undefined),
	});
	const layoutRead = () => { throw new Error("a layout read"); };
	const view = {
		state: { doc }, dom: { isConnected: true, getBoundingClientRect: layoutRead }, dispatch: () => {},
		get scrollDOM() { return layoutRead(); }, get contentDOM() { return layoutRead(); },
		lineBlockAt: layoutRead, lineBlockAtHeight: layoutRead, coordsAtPos: layoutRead, posAtCoords: layoutRead,
	};
	const camera = { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) };
	const recordingCtx = () => new Proxy({} as Record<string, unknown>, {
		get: (t, k) => k in t ? t[k as string] : k === "measureText" ? (text: string) => ({ width: text.length * 7 }) : () => {},
		set: (t, k, v) => { t[k as string] = v; return true; },
	});
	const selection = new SelectionModel();
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	Object.assign(overlay, {
		lineAnchorState: anchors, view, tail, camera, selection,
		filePath: () => path,
		refreshStrip: () => {},
		dressTail: () => {}, queueTailShrink: () => {}, showLassoCursor: () => {}, sayIfPageEmpty: () => {},
		beginLassoSnapshot: () => {}, captureHistoryIdentity: () => null,
		spaceTime: null, spacePreview: null, spacePlan: null, spaceSnapshot: null,
		spaceRowsCache: { get: () => null },
		builder: null, lassoActive: false, lassoPts: [], dragBox: null, dragTotal: null,
		cssWidth: 800, cssHeight: 600, cssScale: 1, scale: 1,
		strokesHere: () => inlineInk.strokes(path),
		committedCtx: recordingCtx(), highlightCtx: recordingCtx(), committedCanvas: { width: 800, height: 600 },
		committedBacking: 1, dpr: 1, extentMayBuild: false, extentArmAsked: false, standIn: null, extentBuild: null,
		highlightPairDeferred: true, indexDirty: false, paintMoving: false, strokeIndex: { query: () => [] },
		markCommittedPaint: () => {}, usableExtent: () => null, armExtentBuild: () => {}, paintAttached: () => {}, attachedLayer: null,
		damage: { addRect: () => {}, addAll: () => {} },
		scheduleRepaint: () => {},
	});
	const redraw = () => {
		calls.length = 0;
		(overlay as unknown as { redrawSelectionUI(): void }).redrawSelectionUI();
		return [...calls];
	};
	return { overlay, selection, redraw };
}

describe("lasso link on a note", () => {
	beforeEach(() => {
		notices.length = 0;
		picks.open.length = 0;
	});

	describe("whole-line command origin", () => {
		const key = "handwriting:noteLink";
		const kinetics = Object.assign(Object.create(TFile.prototype), {
			path: "Kinetics.md", name: "Kinetics.md", basename: "Kinetics", extension: "md",
		}) as TFile;
		const start = "Rate law", end = "Rate law [[Kinetics]]";
		const lines = (s: string) => [ROOMY, s, "third line"];
		const free = () => around("free", 24, 27, LH);
		const make = (name: string, s: string) => rig("origin-" + name + ".md", lines(s), [free()]);
		const plain = (id: string): AttachmentRecord => ({
			v: 1, id, strokeIds: ["free"],
			target: { kind: "paragraph", from: 11, to: 32, text: end, before: "short line ", after: " third line" },
			ref: { x: 0, y: 47 }, layout: { width: 420, font: 26 }, probe: { id: "free", x: 332, y: 60 },
		});
		const marked = (id: string): AttachmentRecord => ({ ...plain(id), [key]: 1 as const });
		const anchored = (s: string) => {
			const stroke = free();
			const lineAnchor = takeAnchor(stroke, {
				lines: 3, lineText: n => lines(s)[n - 1]!, lineTop: n => (n - 1) * LH, pxPerWorld: 1,
			}, SIG);
			expect(lineAnchor?.line).toBe(2);
			return { ...stroke, lineAnchor: lineAnchor! };
		};
		const pageOf = (r: Rig) => {
			const rec = inlineInk.record(r.path);
			return { ...rec.basePage!, surface: "inline" as const, strokes: rec.strokes, attachments: [...inlineInk.attachments(r.path)] };
		};
		const decode = (bytes: string) => {
			const read = parsePage(bytes, "fallback");
			expect([read.recovered, read.damaged, read.futureVersion]).toStrictEqual([false, undefined, undefined]);
			return read.data;
		};
		const check = (r: Rig, records: AttachmentRecord[], ink: InkStroke[], extras: Record<string, Record<string, unknown>> = {}) => {
			const page = pageOf(r);
			expect(page.strokes).toEqual(ink);
			expect(inlineInk.strokes(r.path)).toEqual(ink);
			expect.soft(page.attachments, "complete live records").toStrictEqual(records);
			expect.soft({ ...page.unknownByObject }, "live extras").toStrictEqual(extras);
			const bytes = serializePage(page);
			const raw = JSON.parse(bytes);
			const want = records.map(a => ({ ...extras[a.id], ...a }));
			expect.soft(raw.attachments ?? [], "complete wire records").toStrictEqual(want);
			const opened = decode(bytes);
			expect(opened.pageId).toBe(page.pageId);
			expect.soft(opened.attachments ?? [], "complete decoded records").toStrictEqual(records);
			expect.soft({ ...opened.unknownByObject }, "decoded extras").toStrictEqual(extras);
			const again = JSON.parse(serializePage(opened));
			expect.soft(again.attachments ?? [], "complete resaved records").toStrictEqual(want);
			const legacy = JSON.parse(serializePage({ ...emptyPage(page.pageId), strokes: structuredClone(ink) }));
			expect(JSON.stringify(raw.strokes)).toBe(JSON.stringify(legacy.strokes));
			expect(JSON.stringify(again.strokes)).toBe(JSON.stringify(legacy.strokes));
		};
		const stepHistory = async (r: Rig, action: StateCommand) => {
			expect(r.run(action)).toBe(true);
			await r.flush();
		};
		const manual = async (r: Rig, id: string, before: AttachmentRecord, after: AttachmentRecord) => {
			const n = r.sent().length, depth = r.depth();
			const actual = await r.attach(["free"]);
			expect([r.sent().length, r.depth(), r.text()]).toEqual([n + 1, depth + 1, lines(end).join("\n")]);
			const ops = r.sent()[n]!.effects.filter(e => e.is(inkEffect)).map(e => e.value as InkOp);
			expect(r.sent()[n]!.docChanged).toBe(false);
			expect(ops).toHaveLength(1);
			const op = ops[0]!;
			if (op.type !== "attach") throw Error("missing manual Attach");
			expect([op.id, actual.id, actual.target]).toStrictEqual([id, id, plain(id).target]);
			expect.soft([op.before, op.after], "manual history").toStrictEqual([before, after]);
		};

		it("Free ink through the picker then manual Attach on the identical paragraph and ID", async () => {
			const r = make("picker", start);
			const updates = vi.spyOn(r.overlay, "updateLineAnchors");
			const skipped = vi.spyOn(r.anchors, "skipped");
			const tracked = vi.spyOn(r.anchors, "docChanged");
			let step = 0;
			check(r, [], [free()]);
			expect(await linkTo(r, ["free"], kinetics, () => {
				expect(picks.open.map(p => p.sourcePath)).toEqual([r.path]);
				expect(r.writes()).toEqual({ dispatches: 0, persists: 0 });
			})).toBe("linked");
			expect(picks.open).toHaveLength(0);
			expect(r.writes()).toEqual({ dispatches: 1, persists: 1 });
			const id = groupOf(r.path, "free")!.id;
			expect(id.length).toBeGreaterThan(0);
			const linked = marked(id), attached = plain(id);
			const verify = (depth: number) => {
				const s = depth ? end : start;
				expect([r.text(), r.depth()]).toEqual([lines(s).join("\n"), depth]);
				const tr = r.sent().at(-1)!;
				const changed = r.sent().filter(t => t.docChanged);
				expect(changed).toHaveLength(Math.min(++step, 3));
				expect(updates.mock.calls).toHaveLength(changed.length);
				expect(skipped.mock.calls).toHaveLength(1);
				expect(tracked.mock.calls).toHaveLength(changed.length - 1);
				changed.forEach((t, i) => {
					const [u] = updates.mock.calls[i]!;
					expect(u.transactions).toHaveLength(1);
					expect(u.transactions[0]).toBe(t);
					expect(u.startState).toBe(t.startState);
					expect(u.changes).toBe(t.changes);
					expect(u.state).toBe(t.state);
					if (i === 0) {
						const [before, changes, after] = skipped.mock.calls[0]!;
						expect(before).toBe(t.startState.doc);
						expect(changes).toBe(t.changes);
						expect(after).toBe(t.state.doc);
					} else {
						const [path, , before, changes, after] = tracked.mock.calls[i - 1]!;
						expect(path).toBe(r.path);
						expect(before).toBe(t.startState.doc);
						expect(changes).toBe(t.changes);
						expect(after).toBe(t.state.doc);
					}
				});
				const expected = anchored(s);
				const invariant = (written: boolean) => {
					expect([r.text(), r.depth(), r.sent().length]).toEqual([lines(s).join("\n"), depth, step]);
					expect(groupOf(r.path, "free")?.id).toBe(depth ? id : undefined);
					const strokes = inlineInk.record(r.path).strokes;
					expect(strokes).toHaveLength(1);
					const { lineAnchor, ...rest } = strokes[0]!;
					expect(rest).toEqual(free());
					const { key: actualKey, above: actualAbove, ...geometry } = lineAnchor!;
					const { key: expectedKey, above: expectedAbove, ...want } = expected.lineAnchor;
					expect(geometry).toStrictEqual(want);
					expect(expectedAbove).toBeTypeOf("number");
					if (written) expect(actualAbove).toBe(expectedAbove);
					else expect([undefined, expectedAbove]).toContain(actualAbove);
					return { actualKey, expectedKey, pending: r.anchors.pendingShifts };
				};
				const pre = invariant(false);
				console.info("picker before serialization", { step, depth, ...pre });
				const prior = anchored(tr.startState.doc.line(2).text).lineAnchor.key;
				expect(pre.pending ? [prior, pre.expectedKey] : [pre.expectedKey]).toContain(pre.actualKey);
				const bytes = serializePage(pageOf(r));
				expect(invariant(true)).toStrictEqual({ actualKey: pre.expectedKey, expectedKey: pre.expectedKey, pending: 0 });
				const opened = decode(bytes);
				expect(JSON.parse(bytes).strokes[0].lineAnchor).toStrictEqual(expected.lineAnchor);
				expect(opened.strokes[0]!.lineAnchor).toStrictEqual(expected.lineAnchor);
				expect(JSON.parse(serializePage(opened)).strokes[0].lineAnchor).toStrictEqual(expected.lineAnchor);
				check(r, depth === 0 ? [] : [depth === 1 ? linked : attached], [anchored(s)]);
			};
			expect(groupOf(r.path, "free")!.target).toStrictEqual(attached.target);
			verify(1);
			const ops = r.sent()[0]!.effects.filter(e => e.is(inkEffect)).map(e => e.value as InkOp);
			expect(ops).toHaveLength(1);
			const op = ops[0]!;
			if (op.type !== "attach") throw Error("missing Link attachment");
			expect.soft([op.before, op.after], "Link history").toStrictEqual([null, linked]);
			await stepHistory(r, undo);
			verify(0);
			await stepHistory(r, redo);
			verify(1);
			await manual(r, id, linked, attached);
			verify(2);
			await stepHistory(r, undo);
			verify(1);
			await stepHistory(r, redo);
			verify(2);
		});

		for (const [label, value] of [
			["numeric", 1], ["absent", undefined], ["string", "1"], ["nested", { v: [1, null, false] }],
		] as const) {
			it("manual Attach from stored " + label, async () => {
				const r = make(label, end), rec = inlineInk.record(r.path);
				const id = "att-old", sibling = { vendor: { parts: ["a", 3] } };
				const raw = JSON.parse(serializePage({ ...pageOf(r), strokes: [anchored(end)], attachments: [plain(id)] }));
				raw.attachments[0] = { ...raw.attachments[0], ...sibling, ...(value === undefined ? {} : { [key]: value }) };
				const loaded = decode(JSON.stringify(raw));
				rec.basePage = loaded;
				rec.strokes = structuredClone(loaded.strokes);
				const original = structuredClone(rec.strokes);
				expect(JSON.stringify(JSON.parse(serializePage(loaded)).strokes)).toBe(JSON.stringify(raw.strokes));
				const extras = { [id]: { ...sibling, ...(value === undefined || value === 1 ? {} : { [key]: value }) } };
				const before = value === 1 ? marked(id) : plain(id);
				const verify = (changed: boolean) => {
					expect([r.text(), r.depth()]).toEqual([lines(end).join("\n"), Number(changed)]);
					check(r, [changed ? plain(id) : before], original, extras);
				};
				verify(false);
				await manual(r, id, before, plain(id));
				verify(true);
				await stepHistory(r, undo);
				verify(false);
				await stepHistory(r, redo);
				verify(true);
			});
		}

		it("refusal and cancellation leave Free ink and history alone", async () => {
			const r = make("refuse", "# Rate law");
			const before = structuredClone([r.writes(), r.depth(), r.text(), pageOf(r)]);
			for (const file of [null, kinetics]) {
				expect(await linkTo(r, ["free"], file)).toBe(file ? "refused" : "cancelled");
				expect(structuredClone([r.writes(), r.depth(), r.text(), pageOf(r)])).toStrictEqual(before);
				check(r, [], [free()]);
			}
		});

		it("text-only Link leaves a manual group unmarked", async () => {
			const line = "brown fox jumps and then crosses the long grassy field";
			const r = rig("origin-text.md", lines(line), [around("a", 6, 9, LH), under("b", 6, 9, LH)]);
			const old = structuredClone(await r.attach(["a", "b"]));
			expect([old.target.kind, old.target.text]).toEqual(["range", "fox"]);
			expect(Object.prototype.hasOwnProperty.call(old, key)).toBe(false);
			const ink = structuredClone(inlineInk.record(r.path).strokes);
			const verify = (changed: boolean) => {
				expect([r.text(), r.depth()]).toEqual([lines(line + (changed ? " [[Kinetics]]" : "")).join("\n"), 1 + Number(changed)]);
				check(r, [old], ink);
			};
			verify(false);
			expect(await linkTo(r, ["a"], kinetics)).toBe("linked");
			expect(r.sent().at(-1)!.effects.some(e => e.is(inkEffect))).toBe(false);
			verify(true);
			await stepHistory(r, undo);
			verify(false);
			await stepHistory(r, redo);
			verify(true);
		});
	});

	it("L1: a note selection draws one circle, the Attach button, and no link circle", () => {
		const r = chromeRig("link-l1.md");
		expect(typeof (r.overlay as unknown as Partial<Linking>).linkSelected, "premise: the note offers the link, through the command").toBe("function");
		r.selection.selectExactly(["free"]);
		const circles = r.redraw().filter((c) => c.startsWith("button ") || /link/i.test(c));
		expect(circles, "one circle under the selection, the Attach button").toEqual(["button loose"]);
	});

	it("B13a: no room and free ink below: refused, zero writes, free ink unmoved", async () => {
		const FOX = TIGHT.indexOf("fox");
		const r = rig("link-b13a.md", [ROOMY, TIGHT, "third line here", "fourth line here"], [around("c", FOX, FOX + 3, LH), around("f", 2, 8, 3 * LH)]);
		expect(COLS - TIGHT.length < (" " + LINK).length, "premise: the link does not fit on the line's last row").toBe(true);
		const free = structuredClone(r.strokeById("f"));
		const before = r.writes(), text = r.text(), n = notices.length;
		expect(await linkTo(r, ["c"]), "the link is refused").toBe("refused");
		expect(notices.length, "a notice says why").toBe(n + 1);
		expect(r.text(), "the note's text is unchanged").toBe(text);
		expect(r.writes(), "nothing is dispatched or saved").toEqual(before);
		expect(inlineInk.attachments(r.path), "no group is made").toHaveLength(0);
		expect(r.strokeById("f"), "the free ink below has not moved").toEqual(free);
	});

	it("B13a': no room and no free ink below: the link is written and the ink attached", async () => {
		const FOX = TIGHT.indexOf("fox");
		const r = rig("link-b13a2.md", [ROOMY, TIGHT, "third line here"], [around("up", 0, 5, 0), around("c", FOX, FOX + 3, LH)]);
		expect(await linkTo(r, ["c"]), "the link is made").toBe("linked");
		expect(r.line(2), "the link at the end of the ink's line").toBe(`${TIGHT} ${LINK}`);
		expect(r.line(1), "the line above is unchanged").toBe(ROOMY);
		expect(groupOf(r.path, "c"), "the linked ink is attached").toBeDefined();
		expect(groupOf(r.path, "up"), "the free ink above stays free").toBeUndefined();
	});

	const noteNamed = (basename: string) =>
		Object.assign(Object.create(TFile.prototype), { path: `${basename}.md`, name: `${basename}.md`, basename, extension: "md" }) as TFile;

	it("C2a: font zoom 0.5, a link longer than the room but shorter than twice it, free ink below: refused", async () => {
		const L = "the quick brown foxes";
		const r = rig("link-c2a.md", [ROOMY, L, "third line here", "fourth line here"], [around("c", 4, 9, LH), around("f", 2, 8, 3 * LH)], 0.5);
		const room = COLS - L.length, link = (" " + LINK).length;
		expect(room < link && 2 * room >= link, "premise: the room is under the link's columns and at least half of them").toBe(true);
		expect(r.lineUnder("c"), "premise: the ink is on line 2").toBe(2);
		const text = r.text(), free = structuredClone(r.strokeById("f"));
		expect(await linkTo(r, ["c"]), "no room and free ink below: refused").toBe("refused");
		expect(r.text(), "the note's text is unchanged").toBe(text);
		expect(r.strokeById("f"), "the free ink below has not moved").toEqual(free);
	});

	it("C2b: font zoom 2, a line with room, free ink below: linked", async () => {
		const r = rig("link-c2b.md", [ROOMY, "second line", "third line here"], [around("c", 0, 5, 0), around("f", 2, 8, 2 * LH)], 2);
		const room = COLS - ROOMY.length, link = (" " + LINK).length;
		expect(room >= link && room < 2 * link, "premise: the room holds the link once, not twice").toBe(true);
		expect(r.lineUnder("c"), "premise: the ink is on line 1").toBe(1);
		expect(await linkTo(r, ["c"]), "room on the line: linked").toBe("linked");
		expect(r.line(1), "the link at the end of the ink's line").toBe(`${ROOMY} ${LINK}`);
	});

	it("C2c, C2d: a note name in CJK or in wide emoji whose raw length fits but whose columns do not, free ink below: refused", async () => {
		const L = "a line of text here";
		for (const [i, name] of ["東京大阪名古", "☕".repeat(6)].entries()) {
			const file = noteNamed(name), link = ` [[${name}]]`;
			expect(COLS - L.length >= link.length && COLS - L.length < link.length + 6, `${name}: premise: the raw length fits, the columns do not`).toBe(true);
			const r = rig(`link-c2c-${i}.md`, [ROOMY, L, "third line here", "fourth line here"], [around("c", 2, 6, LH), around("f", 2, 8, 3 * LH)]);
			const text = r.text();
			expect(await linkTo(r, ["c"], file), `${name}: no room and free ink below: refused`).toBe("refused");
			expect(r.text(), `${name}: the note's text is unchanged`).toBe(text);
		}
	});

	it("a note name in CJK, emoji or wide capitals whose columns fit but whose glyphs, in the line's font, do not, free ink below: refused; a short one: linked", async () => {
		const em = (ch: string) => (/\p{Script=Han}/u.test(ch) ? 1 : /\p{Extended_Pictographic}/u.test(ch) ? 1.373 : /[WM]/.test(ch) ? 0.9 : 0.44);
		const cols = (link: string) => [...link].reduce((n, ch) => n + em(ch) / 0.44, 0);
		const cases: [string, string, Answer][] = [
			["my notes", "東京大阪名古屋市", "refused"],
			["notes for today", "🌊🌊🌊🌊", "refused"],
			["notes for today", "WMWMWMWM", "refused"],
			["my notes", "東京大", "linked"],
		];
		for (const [i, [L, name, answer]] of cases.entries()) {
			const link = ` [[${name}]]`, room = COLS - L.length;
			if (answer === "refused") expect(linkColumns(link) <= room && cols(link) > room, `${name}: premise: the columns fit, the glyphs do not`).toBe(true);
			else expect(cols(link) <= room, `${name}: premise: the glyphs fit`).toBe(true);
			const r = rig(`link-font-${i}.md`, [ROOMY, L, "third line here", "fourth line here"], [around("c", 2, 6, LH), around("f", 2, 8, 3 * LH)], 1, { em });
			const text = r.text(), free = structuredClone(r.strokeById("f"));
			expect(await linkTo(r, ["c"], noteNamed(name)), `${name}: ${answer}`).toBe(answer);
			if (answer === "refused") {
				expect(r.text(), `${name}: the note's text is unchanged`).toBe(text);
				expect(r.strokeById("f"), `${name}: the free ink below has not moved`).toEqual(free);
			} else expect(r.line(2), `${name}: the link at the end of the ink's line`).toBe(`${L}${link}`);
		}
	});

	it("no canvas, or a canvas that measures no width: the room check counts columns, wide characters two", async () => {
		const em = (ch: string) => (/\p{Script=Han}/u.test(ch) ? 1 : 0.44);
		const cases: [string, Answer][] = [["東京大阪名古屋市", "linked"], ["東京大阪名古屋市場駅大", "refused"]];
		for (const canvas of ["none", "zero"] as const) {
			for (const [i, [name, answer]] of cases.entries()) {
				const L = "my notes", link = ` [[${name}]]`, room = COLS - L.length;
				expect(linkColumns(link) <= room, `${canvas} ${name}: premise: the columns ${answer === "linked" ? "fit" : "do not fit"}`).toBe(answer === "linked");
				const r = rig(`link-font-${canvas}-${i}.md`, [ROOMY, L, "third line here", "fourth line here"], [around("c", 2, 6, LH), around("f", 2, 8, 3 * LH)], 1, { em, canvas });
				const text = r.text();
				expect(await linkTo(r, ["c"], noteNamed(name)), `${canvas} ${name}: ${answer}`).toBe(answer);
				expect(r.line(2), `${canvas} ${name}: the ink's line`).toBe(answer === "linked" ? `${L}${link}` : text.split("\n")[1]);
			}
		}
	});

	it("the editor's character width read on a short line of narrow letters (under the line's average) or of wide ones (over it): the link counted in the line's font alone; refused where it does not fit there, linked where it does, at zoom 1 and 2", async () => {
		const em = () => 0.44, narrow = 10, wide = CW * 1.55, L = "my notes", room = COLS - L.length;
		const cases: [string, number, number, Answer][] = [
			["abcdefghijklmnopqr", narrow, 1, "refused"],
			["abcdefghijklmno", narrow, 1, "linked"],
			["abcdefghijklmno", narrow, 2, "linked"],
			["abcdefghijklmno", wide, 1, "linked"],
			["abcdefghijklmno", wide, 2, "linked"],
		];
		for (const [i, [name, cw, fz, answer]] of cases.entries()) {
			const link = ` [[${name}]]`;
			if (answer === "refused") expect(link.length * cw <= room * CW && link.length > room, `${name}: premise: fits at the editor's character width, not in the line's font`).toBe(true);
			else expect(link.length <= room && (cw < CW || link.length * cw > room * CW), `${name}: premise: fits in the line's font${cw > CW ? ", not at the editor's character width" : ""}`).toBe(true);
			const r = rig(`link-charw-${i}.md`, [ROOMY, L, "third line here", "fourth line here"], [around("c", 2, 6, LH), around("f", 2, 8, 3 * LH)], fz, { em, charWidth: cw });
			const text = r.text(), free = structuredClone(r.strokeById("f"));
			expect(await linkTo(r, ["c"], noteNamed(name)), `${name} at character width ${cw}, zoom ${fz}: ${answer}`).toBe(answer);
			if (answer === "refused") {
				expect(r.text(), `${name}: the note's text is unchanged`).toBe(text);
				expect(r.strokeById("f"), `${name}: the free ink below has not moved`).toEqual(free);
			} else expect(r.line(2), `${name} at zoom ${fz}: the link at the end of the ink's line`).toBe(`${L}${link}`);
		}
	});

	const openTable = ["a | b", "--- | ---", "1 | 2"];
	const protectedCases: [string, string[], number, Answer][] = [
		["plain", ["ordinary words"], 1, "linked"],
		["table with edge pipes", ["| a | b |", "| --- | --- |", "| 1 | 2 |"], 3, "refused"],
		["table without edge pipes", openTable, 3, "refused"],
		["separator without edge pipes", openTable, 2, "refused"],
		["header without edge pipes", openTable, 1, "refused"],
		["aligned table", ["left | right", ":--- | ---:", "one | two", "three | four"], 4, "refused"],
		["ordinary pipe text", ["one | two", "three | four"], 1, "linked"],
		["ordinary pipe before a table", ["ordinary | words", ...openTable], 1, "linked"],
		["math", ["$$", "x = 1", "$$"], 2, "refused"],
		["comment", ["%%", "hide me", "%%"], 2, "refused"],
		["fenced dollar example then math", ["~~~", "$$", "~~~", "", "$$", "x = 1", "$$"], 6, "refused"],
		["fenced percent example then comment", ["~~~", "%%", "~~~", "", "%%", "hide me", "%%"], 6, "refused"],
		["plain after fenced example", ["~~~", "$$", "~~~", "", "ordinary words"], 5, "linked"],
		["plain after fenced comment example", ["```", "%%", "```", "", "ordinary words"], 5, "linked"],
		["front matter then math", ["---", "example: |", "  $$", "---", "$$", "x = 1", "$$"], 6, "refused"],
		["front matter then comment", ["---", "example: |", "  %%", "...", "%%", "hide me", "%%"], 6, "refused"],
		["plain after front matter math", ["---", "example: |", "  $$", "---", "ordinary words"], 5, "linked"],
		["plain after front matter comment", ["---", "example: |", "  %%", "---", "ordinary words"], 5, "linked"],
	];
	for (const [index, [name, lines, n, expected]] of protectedCases.entries()) {
		it(`B13b picker: ${name}`, async () => {
			const r = rig(`link-protected-${index}.md`, lines, [around("c", 0, 4, (n - 1) * LH)]);
			expect(r.lineUnder("c")).toBe(n);
			const before = r.writes(), ink = structuredClone(inlineInk.strokes(r.path));
			const result = await linkTo(r, ["c"]);
			expect.soft(result).toBe(expected);
			if (expected === "refused") {
				expect.soft(inlineInk.strokes(r.path)).toEqual(ink);
				expect.soft(r.writes()).toEqual(before);
				expect.soft(r.text()).toBe(lines.join("\n"));
				expect.soft(inlineInk.attachments(r.path)).toHaveLength(0);
			} else {
				const linked = lines.slice();
				linked[n - 1] += " " + LINK;
				expect.soft(r.text()).toBe(linked.join("\n"));
				expect.soft(r.writes()).toEqual({ dispatches: before.dispatches + 1, persists: before.persists + 1 });
				const stroke = ink[0]!;
				const lineAnchor = takeAnchor(stroke, {
					lines: linked.length, lineText: (i) => linked[i - 1]!, lineTop: (i) => (i - 1) * LH, pxPerWorld: 1,
				}, SIG);
				expect.soft(lineAnchor?.line).toBe(n);
				expect.soft(inlineInk.strokes(r.path)).toEqual([{ ...stroke, lineAnchor }]);
				expect.soft(inlineInk.attachments(r.path)).toHaveLength(1);
				expect.soft(groupOf(r.path, "c")).toMatchObject({
					strokeIds: ["c"], target: { kind: "paragraph", ...r.lineRange(n), text: linked[n - 1] },
				});
			}
		});
	}

	it("B13b: ink on a code fence, front matter, a table row, an ATX heading, a $$ block or a %% block: nothing written", async () => {
		const cases: [string, string[], number][] = [
			["a code fence", ["```", "code line", "```", "after"], 2],
			["front matter", ["---", "tags: one", "---", "body"], 2],
			["a table row", ["| a | b |", "| --- | --- |", "| 1 | 2 |", "after"], 3],
			["an ATX heading", ["# Heading", "body"], 1],
			["a $$ block", ["$$", "x = 1", "$$", "after"], 2],
			["a %% block", ["%%", "a comment", "%%", "after"], 2],
		];
		for (const [i, [name, lines, n]] of cases.entries()) {
			const r = rig(`link-b13b-${i}.md`, lines, [around("c", 0, 4, (n - 1) * LH)]);
			const before = r.writes(), text = r.text();
			const p = r.link(["c"]);
			if (p) {
				await r.flush();
				if (picks.open.length > 0) choose(TARGET);
				await r.flush();
				expect(await p, `${name}: the link is not made`).not.toBe("linked");
			}
			expect(r.text(), `${name}: the note's text is unchanged`).toBe(text);
			expect(r.writes(), `${name}: nothing is dispatched or saved`).toEqual(before);
			expect(inlineInk.attachments(r.path), `${name}: no group is made`).toHaveLength(0);
		}
	});

	it("C4d: ink on a --- rule line, or on a setext title: nothing written", async () => {
		const cases: [string, string[], number][] = [
			["a --- rule", ["plain words", "", "---", "after"], 3],
			["a setext title", ["Title words", "===", "after"], 1],
		];
		for (const [i, [name, lines, n]] of cases.entries()) {
			const r = rig(`link-c4d-${i}.md`, lines, [around("c", 0, 3, (n - 1) * LH)]);
			expect(r.lineUnder("c"), `${name}: premise: the ink is on line ${n}`).toBe(n);
			const before = r.writes(), text = r.text();
			const p = r.link(["c"]);
			expect(p, `${name}: premise: the link is offered`).not.toBeNull();
			await r.flush();
			choose(TARGET);
			await r.flush();
			expect(await p, `${name}: the link is refused`).toBe("refused");
			expect(r.text(), `${name}: the note's text is unchanged`).toBe(text);
			expect(r.writes(), `${name}: nothing is dispatched or saved`).toEqual(before);
			expect(inlineInk.attachments(r.path), `${name}: no group is made`).toHaveLength(0);
		}
	});

	it("B13f: the link goes before a trailing ^blockid, which stays last, and before a two-space hard break", async () => {
		const id = rig("link-b13f-id.md", ["block id here ^abc", "after"], [around("c", 0, 5, 0)]);
		expect(await linkTo(id, ["c"]), "the link is made").toBe("linked");
		expect(id.line(1), "the link before the block id, ^abc still last").toBe(`block id here ${LINK} ^abc`);
		const hard = rig("link-b13f-break.md", ["hard break  ", "after"], [around("c", 0, 4, 0)]);
		expect(await linkTo(hard, ["c"]), "the link is made").toBe("linked");
		expect(hard.line(1), "the link before the two spaces, the hard break kept").toBe(`hard break ${LINK}  `);
	});

	it("N7: ink by row 2 of a five-row paragraph: the link at the paragraph's end", async () => {
		const para = [...Array<string>(4).fill("one two three four five six"), "end words"].join(" ");
		const rows = rowsOf(para);
		expect(rows.length, "premise: the paragraph is five rows").toBe(5);
		expect(para.slice(rows[1]!.start + 8, rows[1]!.start + 13), "premise: the ink circles a word on row 2").toBe("three");
		const r = rig("link-n7.md", [para, "a second plain line"], [around("c", 8, 13, LH)]);
		expect(await linkTo(r, ["c"]), "the link is made").toBe("linked");
		expect(r.line(1), "the link at the end of the paragraph's last row").toBe(`${para} ${LINK}`);
		expect(r.line(2), "the next line is unchanged").toBe("a second plain line");
		expect(groupOf(r.path, "c"), "the ink is attached").toBeDefined();
	});

	for (const [name, lines, at, down] of [["low under an item's word, an empty item beneath", ["- one", "- ", "- two"], 2, 0.35], ["just under a word, the next line of text beneath", ["one", "two", "three"], 0, 0.15]] as const) {
		it(`a flat line ${name}: the link goes to the line whose word Attach takes`, async () => {
			const flat = () => strokeOf("u", [0, 1.5, 3].map((c) => [X(at + c), (1 + down) * LH]));
			const { target } = await rig(`link-low-attach-${down}.md`, [...lines], [flat()]).attach(["u"]);
			expect([target.kind, target.text], "premise: what Attach takes").toEqual(["range", "one"]);
			const r = rig(`link-low-${down}.md`, [...lines], [flat()]);
			expect(await linkTo(r, ["u"]), "the link is made").toBe("linked");
			expect(r.text().split("\n"), "the link behind that word's line, the others unchanged").toEqual([`${lines[0]} ${LINK}`, ...lines.slice(1)]);
			expect(groupOf(r.path, "u")?.target.text, "the ink on that line").toBe(`${lines[0]} ${LINK}`);
		});
	}

	it("B13c: one Ctrl+Z takes the link text and the attach; Ctrl+Y puts both back", async () => {
		const r = rig("link-b13c.md", [ROOMY, "second line", "third line"], [around("c", 0, 6, LH)]);
		const text = r.text();
		expect(await linkTo(r, ["c"]), "the link is made").toBe("linked");
		const linked = r.text(), group = groupOf(r.path, "c");
		expect(linked, "premise: the link is in the note").toContain(LINK);
		expect(group, "premise: the ink is attached").toBeDefined();
		expect(r.run(undo), "the undo ran").toBe(true);
		expect(r.text(), "one undo takes the link text").toBe(text);
		expect(groupOf(r.path, "c"), "and the attach").toBeUndefined();
		expect(r.run(redo), "the redo ran").toBe(true);
		expect(r.text(), "one redo puts the link text back").toBe(linked);
		expect(groupOf(r.path, "c")?.id, "and the attach").toBe(group!.id);
	});

	const sixOf = (a: AttachmentRecord | undefined) =>
		a ? { kind: a.target.kind, from: a.target.from, to: a.target.to, text: a.target.text, before: a.target.before, after: a.target.after } : null;

	async function linkUndoRedo(r: Rig, between?: () => void) {
		const text = r.text();
		expect(await linkTo(r, ["c"]), "premise: the link is made").toBe("linked");
		const linked = r.text(), live = sixOf(groupOf(r.path, "c"));
		expect(live, "premise: the ink is attached").not.toBeNull();
		expect(r.run(undo), "premise: the undo ran").toBe(true);
		expect(r.text(), "premise: the undo took the link text").toBe(text);
		between?.();
		expect(r.run(redo), "premise: the redo ran").toBe(true);
		return { live, linked, redone: sixOf(groupOf(r.path, "c")) };
	}

	it("C1a-C1d: Ctrl+Z, Ctrl+Y on a new link: the group's target equals the live link's, on a plain line, before ^id, before a hard break, on the last line", async () => {
		const cases: [string, string[], number][] = [
			["a plain line with a line under it", [ROOMY, "second line", "third line"], 2],
			["a line ending ^id", [ROOMY, "block id here ^abc", "third line"], 2],
			["a line ending in a two-space hard break", [ROOMY, "hard break  ", "third line"], 2],
			["the note's last line", [ROOMY, "last line here"], 2],
		];
		for (const [i, [name, lines, n]] of cases.entries()) {
			const r = rig(`link-c1-${i}.md`, lines, [around("c", 0, 4, (n - 1) * LH)]);
			const { live, linked, redone } = await linkUndoRedo(r);
			expect(r.text(), `${name}: premise: the redo put the link text back`).toBe(linked);
			expect(redone, `${name}: after Ctrl+Y the target is the live link's, all six fields`).toEqual(live);
		}
	});

	it("C1e: after Ctrl+Z and Ctrl+Y, the whole link line cut: the target collapses, as a live link's does", async () => {
		const r = rig("link-c1e.md", [ROOMY, "second line", "third line"], [around("c", 0, 4, LH)]);
		await linkUndoRedo(r);
		const line = r.lineRange(2);
		r.dispatch({ changes: { from: line.from, to: line.to + 1 } });
		const a = groupOf(r.path, "c");
		expect(a, "premise: the record is kept").toBeDefined();
		expect(a!.target.to, "the target collapsed: from equals to").toBe(a!.target.from);
	});

	it("C1f: second pane order: the redo's op applied, then its text change heard with no ink effect; and the reverse", async () => {
		for (const order of ["op first", "text first"] as const) {
			const r = rig(`link-c1f-${order.replace(" ", "-")}.md`, [ROOMY, "second line", "third line"], [around("c", 0, 4, LH)]);
			const text = r.text();
			expect(await linkTo(r, ["c"]), "premise: the link is made").toBe("linked");
			const live = sixOf(groupOf(r.path, "c")), linked = r.text();
			const tr = r.sent().find((t) => t.docChanged && t.effects.some((e) => e.is(inkEffect)));
			expect(tr, "premise: the link went in one transaction, text and ink").toBeDefined();
			const op = tr!.effects.find((e) => e.is(inkEffect))!.value as InkOp;
			expect(r.run(undo), "premise: the undo ran").toBe(true);
			expect(r.text(), "premise: the undo took the link text").toBe(text);
			if (order === "op first") {
				r.overlay.applyInkOp(op, true);
				r.dispatch({ changes: tr!.changes });
			} else {
				r.dispatch({ changes: tr!.changes });
				r.overlay.applyInkOp(op, true);
			}
			expect(r.text(), `${order}: premise: the link text is back`).toBe(linked);
			expect(sixOf(groupOf(r.path, "c")), `${order}: the target is the live link's`).toEqual(live);
		}
	});

	it("C1g: identical lines, a group on a middle one, a whole repeat inserted at its line's start: the group moves down, mapped", async () => {
		const SAME = "same words here", lines = Array<string>(9).fill(SAME);
		const r = rig("link-c1g.md", lines, [around("c", 0, 4, 4 * LH)]);
		const a = await r.attach(["c"]);
		const line = r.lineRange(5);
		expect(a.target.from >= line.from && a.target.to <= line.to, "premise: the group targets line 5").toBe(true);
		const was = { from: a.target.from, to: a.target.to };
		r.type(line.from, SAME + "\n");
		const now = groupOf(r.path, "c")!.target;
		expect({ from: now.from, to: now.to }, "the target moved down by the inserted line").toEqual({ from: was.from + SAME.length + 1, to: was.to + SAME.length + 1 });
	});

	it("C1i: Ctrl+Z, a change kept out of history at the next line's start, Ctrl+Y: the target's from and to are the live link's", async () => {
		const r = rig("link-c1i.md", [ROOMY, "second line", "third line"], [around("c", 0, 4, LH)]);
		const { live, redone } = await linkUndoRedo(r, () => r.quiet(r.lineRange(3).from, "zz "));
		expect(r.line(3), "premise: the quiet change is in").toBe("zz third line");
		expect({ from: redone?.from, to: redone?.to }, "after Ctrl+Y the target's place is the live link's").toEqual({ from: live!.from, to: live!.to });
	});

	it("B13g: the attach fails after the dispatch: the text is back, no record; Ctrl+Z changes nothing, Ctrl+Y makes only the attach, Ctrl+Z takes it back", async () => {
		const r = rig("link-b13g.md", [ROOMY, "second line", "third line"], [around("c", 0, 6, LH)]);
		const own = InkOverlayPlugin.prototype.applyAttachSettle;
		vi.spyOn(r.overlay, "applyAttachSettle").mockImplementation(function (this: InkOverlayPlugin, ...a: Parameters<InkOverlayPlugin["applyAttachSettle"]>) {
			return r.text().includes(LINK) ? false : own.apply(this, a);
		});
		const text = r.text(), list = [...inlineInk.attachments(r.path)];
		expect(await linkTo(r, ["c"]), "the link is not made").not.toBe("linked");
		expect(r.text(), "the text is back as it was").toBe(text);
		expect(inlineInk.attachments(r.path), "no record").toEqual(list);
		r.run(undo);
		expect(r.text(), "Ctrl+Z changes no text and brings no link").toBe(text);
		expect(inlineInk.attachments(r.path), "Ctrl+Z changes no record").toEqual(list);
		r.run(redo);
		expect(r.text(), "Ctrl+Y changes no text and brings no link").toBe(text);
		const made = inlineInk.attachments(r.path).filter((a) => !list.includes(a)) as AttachmentRecord[];
		expect(made.map((a) => a.strokeIds), "Ctrl+Y makes the attach alone: one record, the linked stroke").toEqual([["c"]]);
		r.run(undo);
		expect(r.text(), "the next Ctrl+Z changes no text").toBe(text);
		expect(inlineInk.attachments(r.path), "and takes the attach back").toEqual(list);
	});

	it("B13g: dry run: a kept stroke taken out between the line's measure read and its write: refused, no dispatch", async () => {
		const r = rig("link-b13g-dry.md", [ROOMY, "second line", "third line"], [around("c", 0, 6, LH), around("d", 7, 11, LH)]);
		const before = r.writes(), text = r.text(), n = notices.length;
		const p = r.link(["c", "d"]);
		expect(p, "the link is offered for this selection").not.toBeNull();
		await r.flush();
		r.beforeNextWrite(() => r.remove("d"));
		choose(TARGET);
		await r.flush();
		expect(r.strokeById("d"), "premise: the stroke went while the measure was out").toBeUndefined();
		expect(await p!, "the link is refused").toBe("refused");
		expect(notices.length, "a notice says why").toBe(n + 1);
		expect(r.text(), "the note's text is unchanged").toBe(text);
		expect(r.writes().dispatches, "no dispatch").toBe(before.dispatches);
		expect(groupOf(r.path, "c"), "no group is made").toBeUndefined();
	});

	it("B13d: the picker cancelled: zero writes", async () => {
		const r = rig("link-b13d.md", [ROOMY, "second line", "third line"], [around("c", 0, 6, LH)]);
		const before = r.writes(), text = r.text();
		expect(await linkTo(r, ["c"], null), "the link is cancelled").toBe("cancelled");
		expect(r.text(), "the note's text is unchanged").toBe(text);
		expect(r.writes(), "nothing is dispatched or saved").toEqual(before);
		expect(groupOf(r.path, "c"), "no group is made").toBeUndefined();
	});

	it("B13h: a line typed above while the picker is open, then the pick: the link on the line under the ink", async () => {
		const lines = ["first line", "second line", "third line"];
		const r = rig("link-b13h-typed.md", lines, [around("c", 0, 6, LH)]);
		expect(r.lineUnder("c"), "premise: the ink is on line 2").toBe(2);
		let n = 0;
		const answer = await linkTo(r, ["c"], TARGET, () => {
			r.type(0, "typed line\n");
			n = r.lineUnder("c");
		});
		expect(answer, "the link is made").toBe("linked");
		const now = ["typed line", ...lines];
		now[n - 1] += ` ${LINK}`;
		expect(r.text(), "the link at the end of the line under the ink at the choice, every other line unchanged").toBe(now.join("\n"));
	});

	it("B13h: the kept stroke deleted while the picker is open: refused", async () => {
		const r = rig("link-b13h-deleted.md", [ROOMY, "second line", "third line"], [around("c", 0, 6, LH)]);
		const before = r.writes(), text = r.text(), n = notices.length;
		expect(await linkTo(r, ["c"], TARGET, () => r.remove("c")), "the link is refused").toBe("refused");
		expect(notices.length, "a notice says why").toBe(n + 1);
		expect(r.text(), "the note's text is unchanged").toBe(text);
		expect(r.writes().dispatches, "no dispatch").toBe(before.dispatches);
	});

	it("B13h: one of two kept strokes deleted while the picker is open: refused, nothing linked", async () => {
		const r = rig("link-b13h-one-of-two.md", [ROOMY, "second line", "third line"], [around("c", 0, 6, LH), around("d", 7, 11, LH)]);
		const before = r.writes(), text = r.text(), n = notices.length;
		expect(await linkTo(r, ["c", "d"], TARGET, () => r.remove("d")), "the link is refused").toBe("refused");
		expect(r.strokeById("c"), "premise: the other kept stroke is still here").toBeDefined();
		expect(notices.length, "a notice says why").toBe(n + 1);
		expect(r.text(), "the note's text is unchanged").toBe(text);
		expect(r.writes().dispatches, "no dispatch").toBe(before.dispatches);
		expect(groupOf(r.path, "c"), "the stroke left is not attached").toBeUndefined();
	});

	it("B13h: Escape clears the selection while the picker is open, then the pick: the link on the kept ink's line", async () => {
		const r = rig("link-b13h-escape.md", [ROOMY, "second line", "third line"], [around("c", 0, 6, LH)]);
		expect(await linkTo(r, ["c"], TARGET, () => r.selection.clear()), "the link is made").toBe("linked");
		expect(r.line(2), "the link at the end of the kept ink's line").toBe(`second line ${LINK}`);
		expect(r.line(1), "the line above is unchanged").toBe(ROOMY);
		expect(groupOf(r.path, "c"), "the kept ink is attached").toBeDefined();
	});

	it("B13h: the selection moved to other ink while the picker is open: still the kept ink's line", async () => {
		const r = rig("link-b13h-moved.md", [ROOMY, "second line", "third line"], [around("c", 0, 6, LH), around("o", 0, 5, 2 * LH)]);
		expect(await linkTo(r, ["c"], TARGET, () => r.selection.selectExactly(["o"])), "the link is made").toBe("linked");
		expect(r.line(2), "the link at the end of the kept ink's line").toBe(`second line ${LINK}`);
		expect(r.line(3), "the other ink's line is unchanged").toBe("third line");
		expect(groupOf(r.path, "c"), "the kept ink is attached").toBeDefined();
		expect(groupOf(r.path, "o"), "the ink selected later is not").toBeUndefined();
	});

	it("B13e: nothing shown moves on the measure after the write", async () => {
		const r = rig("link-b13e.md", [ROOMY, "second line", "third line here"], [around("c", 0, 6, LH), around("f", 0, 5, 2 * LH)]);
		const before = { linked: r.shown("c"), below: r.shown("f") };
		expect(await linkTo(r, ["c"]), "the link is made").toBe("linked");
		await r.flush();
		expect({ linked: r.shown("c"), below: r.shown("f") }, "the linked ink and the ink below are shown where they were").toEqual(before);
	});

	for (const change of ["lose f", "lose a", "before choice", "reload", "intact"] as const) {
		it(`mixed picker: ${change}`, async () => {
			const line = "brown fox jumps";
			const r = rig(`mixed-${change}.md`, [ROOMY, line, "third line"], [
				around("a", 6, 9, LH), under("b", 6, 9, LH), around("f", 0, 5, LH),
			]);
			const group = groupState(await r.attach(["a", "b"]));
			const rec = inlineInk.record(r.path);
			const snapshot = () => structuredClone({
				writes: r.writes(), history: r.depth(), text: r.text(), groups: inlineInk.attachments(r.path),
				all: rec.strokes, visible: inlineInk.strokes(r.path),
			});
			const before = snapshot(), n = notices.length;
			let changed: ReturnType<typeof snapshot> | undefined;
			const interrupt = () => {
				if (change === "reload") {
					rec.localStrokeIds = new Set(["a", "b"]);
					rec.reloading = true;
					expect(inlineInk.holdsAll(r.path, ["a", "f"])).toBe(true);
				} else r.remove(change === "lose a" ? "a" : "f");
				changed = snapshot();
				expect(changed.visible.map((s) => s.id)).not.toContain(change === "lose a" ? "a" : "f");
			};
			const answer = await linkTo(r, ["a", "f"], TARGET, () => {
				if (change === "before choice") interrupt();
				else if (change !== "intact") r.beforeNextWrite(interrupt);
			});
			if (change !== "intact") {
				expect(changed).toBeDefined();
				expect.soft(answer).toBe("refused");
				expect.soft(notices.slice(n)).toEqual([LINK_STRINGS.gone]);
				expect.soft(snapshot()).toEqual(changed);
				return;
			}
			expect(answer).toBe("linked");
			expect(r.writes().dispatches).toBe(before.writes.dispatches + 1);
			expect(r.sent().at(-1)!.effects.some((e) => e.is(inkEffect))).toBe(false);
			const check = (linked: boolean) => {
				expect(r.line(2)).toBe(linked ? `${line} ${LINK}` : line);
				expect(r.depth()).toBe(before.history + Number(linked));
				expect(inlineInk.attachments(r.path)).toHaveLength(1);
				expect(groupState(groupOf(r.path, "a"))).toEqual(group);
				expect(groupOf(r.path, "f")).toBeUndefined();
				expect(rec.strokes).toEqual(before.all);
			};
			check(true);
			expect(r.run(undo)).toBe(true);
			check(false);
			expect(r.run(redo)).toBe(true);
			check(true);
		});
	}

	const groupState = (a: AttachmentRecord | undefined) =>
		a ? { id: a.id, members: [...a.strokeIds].sort(), kind: a.target.kind, text: a.target.text, ...placeOf(a) } : null;

	it("N6: linking one stroke of a group writes the link text alone: the group stays as it was after the link, Ctrl+Z and Ctrl+Y", async () => {
		const L2 = "brown fox jumps", FOX = L2.indexOf("fox");
		const r = rig("link-n6.md", [ROOMY, L2, "third line"], [around("a", FOX, FOX + 3, LH), under("b", FOX, FOX + 3, LH)]);
		const old = await r.attach(["a", "b"]);
		expect([old.target.kind, old.target.text], "premise: the group targets the word").toEqual(["range", "fox"]);
		const was = groupState(old);
		expect(await linkTo(r, ["a"]), "the link is made").toBe("linked");
		expect(r.line(2), "the link at the end of the line").toBe(`${L2} ${LINK}`);
		expect(inlineInk.attachments(r.path), "still one group").toHaveLength(1);
		expect(groupState(groupOf(r.path, "a")), "after the link the group is as it was: id, members, target").toEqual(was);
		expect(r.run(undo), "the undo ran").toBe(true);
		expect(r.line(2), "one Ctrl+Z takes the link text").toBe(L2);
		expect(groupState(groupOf(r.path, "a")), "after Ctrl+Z the group is as it was").toEqual(was);
		expect(r.run(redo), "the redo ran").toBe(true);
		expect(r.line(2), "Ctrl+Y puts the link text back").toBe(`${L2} ${LINK}`);
		expect(groupState(groupOf(r.path, "a")), "after Ctrl+Y the group is as it was").toEqual(was);
	});

	it("N6: a group whose target ends at the line's end, where the link goes: the group stays as it was after the link, Ctrl+Z and Ctrl+Y", async () => {
		const L2 = "brown fox jumps", JUMPS = L2.indexOf("jumps");
		const r = rig("link-n6-end.md", [ROOMY, L2, "third line"], [around("a", JUMPS, JUMPS + 5, LH), under("b", JUMPS, JUMPS + 5, LH)]);
		const old = await r.attach(["a", "b"]);
		expect([old.target.kind, old.target.text], "premise: the group targets the last word").toEqual(["range", "jumps"]);
		expect(old.target.to, "premise: the old target ends at the line's end, where the link goes").toBe(r.lineRange(2).to);
		const was = groupState(old);
		expect(await linkTo(r, ["a"]), "the link is made").toBe("linked");
		expect(r.line(2), "the link text in the doc").toBe(`${L2} ${LINK}`);
		expect(groupState(groupOf(r.path, "a")), "after the link the group is as it was: id, members, target").toEqual(was);
		expect(r.run(undo), "the undo ran").toBe(true);
		expect(r.line(2), "one Ctrl+Z takes the link text").toBe(L2);
		expect(groupState(groupOf(r.path, "a")), "after Ctrl+Z the group is as it was").toEqual(was);
		expect(r.run(redo), "the redo ran").toBe(true);
		expect(r.line(2), "Ctrl+Y puts the link text back").toBe(`${L2} ${LINK}`);
		expect(groupState(groupOf(r.path, "a")), "after Ctrl+Y the group is as it was").toEqual(was);
	});

	it("N6: a group's stroke and a free stroke selected together: the link text alone, the group as it was, the free stroke still free", async () => {
		const L2 = "brown fox jumps", FOX = L2.indexOf("fox");
		const r = rig("link-n6-free.md", [ROOMY, L2, "third line"], [around("a", FOX, FOX + 3, LH), under("b", FOX, FOX + 3, LH), around("f", 0, 5, LH)]);
		const old = await r.attach(["a", "b"]);
		const was = groupState(old);
		expect(await linkTo(r, ["a", "f"]), "the link is made").toBe("linked");
		expect(r.line(2), "the link at the end of the line").toBe(`${L2} ${LINK}`);
		expect(inlineInk.attachments(r.path), "still one group").toHaveLength(1);
		expect(groupState(groupOf(r.path, "a")), "the group is as it was").toEqual(was);
		expect(groupOf(r.path, "f"), "the free stroke is in no group").toBeUndefined();
		expect(r.run(undo), "the undo ran").toBe(true);
		expect(r.line(2), "one Ctrl+Z takes the link text").toBe(L2);
		expect(groupOf(r.path, "f"), "the free stroke is still free").toBeUndefined();
		expect(groupState(groupOf(r.path, "a")), "and the group as it was").toEqual(was);
	});

	it("B13a: no room and free ink below, the free ink selected with a group's stroke: refused, zero writes, the free ink unmoved", async () => {
		const L = [ROOMY, "alpha beta", TIGHT, "fourth line here", "fifth line"], BETA = "alpha beta".indexOf("beta");
		const r = rig("link-b13a-grouped.md", L, [around("a", BETA, BETA + 4, LH), under("b", BETA, BETA + 4, LH), around("f", 2, 8, 3 * LH)]);
		await r.attach(["a", "b"]);
		expect(COLS - TIGHT.length < (" " + LINK).length, "premise: the link does not fit on the tight line's last row").toBe(true);
		expect(r.lineUnder("f"), "premise: the free stroke sits by line 4").toBe(4);
		const text = r.text(), before = r.writes(), free = structuredClone(r.strokeById("f"));
		expect(await linkTo(r, ["a", "f"]), "no room and free ink below: the link is refused").toBe("refused");
		expect(r.text(), "the note's text is unchanged").toBe(text);
		expect(r.writes().dispatches, "no dispatch").toBe(before.dispatches);
		expect(r.strokeById("f"), "the free stroke is unmoved").toEqual(free);
		expect(groupOf(r.path, "f"), "the free stroke is in no group").toBeUndefined();
	});

	it("Link shows the link icon and Attach on the same line keeps the loops, after a save and a reopen too", async () => {
		const line = "Rate law";
		const linked = rig("symbol-link.md", [ROOMY, line, "third line"], [around("c", 24, 27, LH)]);
		expect(await linkTo(linked, ["c"])).toBe("linked");
		const text = linked.line(2);
		expect(text, "premise: the link is written at the line's end").toBe(`${line} ${LINK}`);
		const attached = async (name: string, c0: number, c1: number) => {
			const r = rig(`symbol-${name}.md`, [ROOMY, text, "third line"], [around("c", c0, c1, LH)]);
			await r.attach(["c"]);
			return r;
		};
		const rows: [action: string, r: Rig, icon: boolean][] = [
			["Link on free ink", linked, true],
			["Attach beside the same line", await attached("same", 24, 27), false],
			["Attach to a word on the line", await attached("word", 0, 4), false],
			["Attach on the link's own text", await attached("token", line.length + 1, text.length), true],
		];
		const seen = rows.map(([action, r]) => {
			const live = groupOf(r.path, "c")!;
			const back = reopened(r.path, r.text());
			expect(back, `${action}: one record after the reopen`).toHaveLength(1);
			expect(back[0], `${action}: the reopen reads the record as saved`).toEqual(live);
			return [action, targetsNote(live), targetsNote(back[0]!)];
		});
		expect(seen).toEqual(rows.map(([action, , icon]) => [action, icon, icon]));
	});
});

describe("LassoLink pure", () => {
	it("B13f: linkInsertPoint: before a trailing ^blockid, before trailing whitespace, else the line's end", () => {
		expect(linkInsertPoint("block id here ^abc"), "before the block id").toEqual({ at: 13, sep: " " });
		expect(linkInsertPoint("hard break  "), "before the two-space hard break").toEqual({ at: 10, sep: " " });
		expect(linkInsertPoint("plain words"), "at the end, one space before the link").toEqual({ at: 11, sep: " " });
		expect(linkInsertPoint(""), "an empty line: no space").toEqual({ at: 0, sep: "" });
		expect(linkInsertPoint("   "), "a line of spaces: at its start, no space").toEqual({ at: 0, sep: "" });
	});

	it("B13b: lineLinkRefusal: front matter, a code fence, an ATX heading, a table row, $$, %% and an embed-only line are refused", () => {
		const lines = [
			"---", "tags: one", "---",
			"plain words here",
			"```", "code inside", "```",
			"# Heading", "###### Six",
			"#tag not a heading",
			"| a | b |", "| --- | --- |", "| 1 | 2 |",
			"$$", "x = 1", "$$", "$$x = 2$$",
			"%%", "a comment", "%%", "%% one line comment %%",
			"![[pic.png]]",
			"text with ![[pic.png]] inside",
		];
		const state = EditorState.create({ doc: lines.join("\n") });
		const answer = (n: number) => lineLinkRefusal(state, state.doc.line(n));
		const allowed = new Set([4, 10, 23]);
		for (let n = 1; n <= lines.length; n++) {
			const a = answer(n);
			if (allowed.has(n)) expect(a, `line ${n} "${lines[n - 1]}" takes a link`).toBeNull();
			else expect(typeof a === "string" && a.length > 0, `line ${n} "${lines[n - 1]}" is refused with a notice`).toBe(true);
		}
	});

	it("C2e: linkColumns: ASCII 1 each; CJK, fullwidth and wide emoji 2 each; a joiner and a combining mark 1 each", () => {
		expect(linkColumns(" [[Target]]"), "ASCII").toBe(11);
		expect(linkColumns("漢字"), "CJK").toBe(4);
		expect(linkColumns("ＡＢ"), "fullwidth").toBe(4);
		expect(linkColumns("☕"), "a BMP wide emoji").toBe(2);
		expect(linkColumns("\u{1F389}"), "an astral emoji, one code point").toBe(2);
		expect(linkColumns("\u{1F468}‍\u{1F469}"), "two emoji and a joiner").toBe(5);
		expect(linkColumns("é"), "a letter and a combining accent").toBe(2);
		expect(linkColumns(""), "nothing").toBe(0);
	});

	it("C4a: lineLinkRefusal: a thematic break after a blank line is refused: ---, ***, ___, - - -, with spaces", () => {
		const rules = ["---", "***", "___", "- - -", "   ***", "_ _ _  ", "-----"];
		for (const rule of rules) {
			const state = EditorState.create({ doc: ["plain words", "", rule, "", "after"].join("\n") });
			const a = lineLinkRefusal(state, state.doc.line(3));
			expect(a, `"${rule}" after a blank line is refused with the protected-line notice`).toBe(LINK_STRINGS.protectedLine);
			expect(lineLinkRefusal(state, state.doc.line(1)), `premise: the plain line above "${rule}" takes a link`).toBeNull();
		}
		const fence = EditorState.create({ doc: ["```", "code", "```", "---", "after"].join("\n") });
		expect(lineLinkRefusal(fence, fence.doc.line(4)), "a rule under a closed fence is refused, as a rule").toBe(LINK_STRINGS.protectedLine);
		expect(lineLinkRefusal(fence, fence.doc.line(5)), "the line after it takes a link").toBeNull();
	});

	it("C4b: lineLinkRefusal: a setext heading, = or -, is refused on its underline and on its title lines", () => {
		for (const under of ["===", "---", "  =", "-"]) {
			const state = EditorState.create({ doc: ["", "Title words", under, "", "after"].join("\n") });
			expect(lineLinkRefusal(state, state.doc.line(3)), `the underline "${under}" is refused`).toBe(LINK_STRINGS.protectedLine);
			expect(lineLinkRefusal(state, state.doc.line(2)), `the title over "${under}" is refused`).toBe(LINK_STRINGS.protectedLine);
			expect(lineLinkRefusal(state, state.doc.line(5)), "premise: the line after takes a link").toBeNull();
		}
		const two = EditorState.create({ doc: ["first title line", "second title line", "===", "after"].join("\n") });
		expect(lineLinkRefusal(two, two.doc.line(1)), "a two-line setext title: its first line is refused").toBe(LINK_STRINGS.protectedLine);
		expect(lineLinkRefusal(two, two.doc.line(2)), "and its second").toBe(LINK_STRINGS.protectedLine);
	});

	it("C4c: lineLinkRefusal: === after a blank line, or under a list item, is plain text; a line over a list item takes a link", () => {
		const blank = EditorState.create({ doc: ["plain words", "", "===", "after"].join("\n") });
		expect(lineLinkRefusal(blank, blank.doc.line(3)), "=== after a blank line takes a link").toBeNull();
		const item = EditorState.create({ doc: ["- an item", "===", "after"].join("\n") });
		expect(lineLinkRefusal(item, item.doc.line(2)), "=== under a list item (a lazy continuation) takes a link").toBeNull();
		expect(lineLinkRefusal(item, item.doc.line(1)), "the list item over === takes a link").toBeNull();
		const list = EditorState.create({ doc: ["plain words", "- an item", "after"].join("\n") });
		expect(lineLinkRefusal(list, list.doc.line(1)), "a plain line over a list item takes a link").toBeNull();
	});

	it("B12: resolveLinkTarget: the path when it exists; else the rename chain A->B->C, a cycle A->B->A stops, 500 hops at most", () => {
		const has = (...paths: string[]) => (p: string) => paths.includes(p);
		const chain: [string, string][] = [["A.md", "B.md"], ["B.md", "C.md"]];
		expect(resolveLinkTarget("A.md", has("A.md", "C.md"), chain), "a note made again at the old path: the path wins").toBe("A.md");
		expect(resolveLinkTarget("A.md", has("C.md"), chain), "the chain A->B->C ends at C").toBe("C.md");
		expect(resolveLinkTarget("A.md", has("B.md"), chain), "the last path on the chain that exists").toBe("B.md");
		expect(resolveLinkTarget("A.md", has(), chain), "nothing on the chain exists").toBeNull();
		const cycle: [string, string][] = [["A.md", "B.md"], ["B.md", "A.md"]];
		expect(resolveLinkTarget("A.md", has(), cycle), "a cycle stops at the first repeat").toBeNull();
		expect(resolveLinkTarget("A.md", has("B.md"), cycle), "a cycle with B there gives B").toBe("B.md");
		const long = Array.from({ length: 600 }, (_, i) => [`n${i}.md`, `n${i + 1}.md`] as [string, string]);
		expect(resolveLinkTarget("n0.md", has("n400.md", "n600.md"), long), "the walk stops after 500 hops").toBe("n400.md");
	});

	it("B12: recordLinkRename: newest last, the oldest dropped past the cap, the ledger given left as it was", () => {
		const ledger: [string, string][] = [["A.md", "B.md"]];
		expect(recordLinkRename(ledger, "B.md", "C.md"), "the rename added last").toEqual([["A.md", "B.md"], ["B.md", "C.md"]]);
		expect(ledger, "the ledger given is not changed").toEqual([["A.md", "B.md"]]);
		const full = Array.from({ length: 500 }, (_, i) => [`n${i}.md`, `n${i + 1}.md`] as [string, string]);
		const capped = recordLinkRename(full, "x.md", "y.md");
		expect(capped, "the default cap is 500").toHaveLength(500);
		expect(capped[0], "the oldest dropped").toEqual(["n1.md", "n2.md"]);
		expect(capped.at(-1), "the newest last").toEqual(["x.md", "y.md"]);
		expect(recordLinkRename([["a", "b"], ["b", "c"], ["c", "d"]], "d", "e", 3), "a cap of 3").toEqual([["b", "c"], ["c", "d"], ["d", "e"]]);
	});

	it.each([
		["[[1.6.0]]", "", true],
		["[[Dr. Smith]]", "", true],
		["[[2026.12.15]]", "", true],
		["[[1.6.0.md]]", "", true],
		["[Notes](1.6.0.md)", "", true],
		["[[folder/Dr. Smith.md]]", "", true],
		["[[Plain note]]", "", true],
		["[[photo.png]]", "", false],
		["[[paper.pdf]]", "", false],
		["[[board.canvas]]", "", false],
		["[[note]]", "!", false],
		["[[]]", "", false],
	])("targetsNote: a hand-tied range of exactly %j (before %j) shows the link symbol: %s", (text, before, want) => {
		const a: AttachmentRecord = {
			v: 1, id: "g", strokeIds: ["s"],
			target: { kind: "range", from: 10, to: 10 + text.length, text, before, after: "" },
			ref: { x: 0, y: 0 }, layout: { width: 600, font: 16 }, probe: { id: "s", x: 0, y: 0 },
		};
		expect(targetsNote(a)).toBe(want);
	});
});
