import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { BlockType, type ViewUpdate } from "@codemirror/view";
import { history, redo, undo, undoDepth } from "@codemirror/commands";

const notices: string[] = [];
const picks = vi.hoisted(() => ({ open: [] as { resolve(file: unknown): void }[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	const { StateField } = await import("@codemirror/state");
	const editorInfoField = StateField.define<unknown>({ create: () => null, update: (value) => value });
	return { ...actual, editorInfoField, Notice: class { constructor(message: string) { notices.push(message); } } };
});
vi.mock("../commands/LassoLinkPicker", () => ({
	pickLinkTarget: () => new Promise((resolve) => void picks.open.push({ resolve })),
}));

import { TFile, editorInfoField } from "obsidian";
import { InkOverlayPlugin } from "./InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport, type InkOp } from "./InkHistory";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { emptyPage, parsePage, serializePage, type ImageData } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { StrokeIndex } from "../ink/StrokeIndex";
import { SelectionModel } from "../objects/SelectionModel";
import { isOpaqueAttachment, targetsNote, type AttachmentData, type AttachmentRecord } from "./InkAttachments";
import { autoAttachLifted, setAutoAttach } from "./AutoAttach";
import { clearInkClipboard } from "./InkClipboard";
import { LINK_STRINGS } from "./LassoLink";
import { beginTransform, handlePoints } from "./LassoTransform";
import { isRide, pinsOf, ties, type Ride } from "../images/NoteImageFollow";
import { pageImages } from "../images/NoteImageSelection";

const CW = 14, LH = 40, FH = 26, COLS = 30;
const SIG = { width: COLS * CW, fontPx: 26, charWidth: CW };
const TARGET = Object.assign(Object.create(TFile.prototype), { path: "Target.md", name: "Target.md", basename: "Target", extension: "md" }) as TFile;
const LINK = "[[Target]]";
const LINES = ["short line", "second line", "third line here", "fourth line", "fifth line"];
const TIGHT = "the quick brown fox jumps";

type Answer = "linked" | "refused" | "cancelled";
type Measure = { key?: unknown; read: () => unknown; write: (m: unknown) => void };
type PageIn = { images: ImageData[]; strokes: InkStroke[]; attachments?: AttachmentData[] };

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

function strokeOf(id: string, pts: [number, number][]): InkStroke {
	const points = pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

const PIC = "picture";
const picture = (): ImageData => ({ id: PIC, x: 200, y: 44, width: 160, height: 100, z: 0 });
const inkOnIt = () => strokeOf("s", [[220, 58], [260, 62], [300, 58], [340, 62]]);
const freeBy = (id: string, n: number) => strokeOf(id, [[40, (n - 1) * LH + 14], [60, (n - 1) * LH + 26], [80, (n - 1) * LH + 14]]);

let sequence = 0, persists = 0;

function rig(lines: readonly string[], page: PageIn) {
	const path = `link-picture-${sequence++}.md`, rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), surface: "inline", attachments: [] };
	rec.images = page.images.map((i) => ({ ...i }));
	rec.strokes = page.strokes;
	rec.attachments = [...(page.attachments ?? [])];
	Object.defineProperty(inlineInk, "persist", { value: () => void persists++, configurable: true });
	const note = Object.assign(Object.create(TFile.prototype), { path, name: path, basename: path.replace(/\.md$/, ""), extension: "md" }) as TFile;
	const app = { fileManager: { generateMarkdownLink: (file: TFile) => `[[${file.basename}]]` } };
	let state = EditorState.create({
		doc: lines.join("\n"),
		extensions: [history(), inkHistorySupport(), editorInfoField.init(() => ({ app, file: note, editor: {} }) as never)],
	});
	const rowsAt = (n: number) => rowsOf(state.doc.line(n).text);
	const topOf = (n: number) => {
		let top = 0;
		for (let i = 1; i < n; i++) top += rowsAt(i).length * LH;
		return top;
	};
	const blockOf = (n: number) => {
		const line = state.doc.line(n), top = topOf(n), height = rowsAt(n).length * LH;
		return { from: line.from, to: line.to, top, bottom: top + height, height, type: BlockType.Text };
	};
	const layout = (): LineLayout => ({ lines: state.doc.lines, lineText: (n) => state.doc.line(n).text, lineTop: (n) => topOf(n), pxPerWorld: 1 });
	const anchors = new LineAnchors(layout);
	anchors.setSignature(SIG);
	anchors.drawn(1, state.doc.lines);
	anchors.drawn(1, state.doc.lines, true, true);
	const selection = new SelectionModel();
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const queue: Measure[] = [];
	const noop = () => {};
	let dispatches = 0;
	const dispatch = (...input: (Transaction | TransactionSpec)[]) => {
		const first = input[0];
		const tr = first instanceof Transaction ? first : state.update(...(input as TransactionSpec[]));
		const startState = state;
		state = tr.state;
		dispatches++;
		let spent = false;
		if (!tr.annotation(inkApplied)) {
			const ops = tr.effects.filter((e) => e.is(inkEffect)).map((e) => e.value as InkOp);
			let changed = false;
			if (ops.length < 2 || ops.every((op) => overlay.inkOpStands(op, tr.docChanged)))
				for (const op of ops) changed = overlay.applyInkOp(op, tr.docChanged) || changed;
			spent = ops.length > 0 && !changed;
		}
		if (tr.docChanged) overlay.updateLineAnchors({
			view, transactions: [tr], changes: tr.changes, startState, state, docChanged: true, geometryChanged: true,
		} as unknown as ViewUpdate);
		if (spent && !tr.docChanged) (tr.isUserEvent("undo") ? undo : redo)({ state, dispatch });
	};
	const view = {
		scaleX: 1, scaleY: 1, defaultLineHeight: LH,
		get state() { return state; },
		get viewport() { return { from: 0, to: state.doc.length }; },
		lineBlockAt: (pos: number) => blockOf(state.doc.lineAt(pos).number),
		lineBlockAtHeight: (h: number) => {
			for (let n = 1; n < state.doc.lines; n++) if (h < blockOf(n).bottom) return blockOf(n);
			return blockOf(state.doc.lines);
		},
		coordsAtPos: (pos: number, side: -1 | 1 = 1) => {
			const line = state.doc.lineAt(pos), o = pos - line.from, rows = rowsAt(line.number);
			let r = 0;
			if (side < 0) while (r < rows.length - 1 && o > rows[r]!.end) r++;
			else while (r < rows.length - 1 && o >= rows[r + 1]!.start) r++;
			const left = (o - rows[r]!.start) * CW, top = topOf(line.number) + r * LH + (LH - FH) / 2;
			return { left, right: left, top, bottom: top + FH };
		},
		requestMeasure: (req: Measure) => {
			const i = req.key === undefined ? -1 : queue.findIndex((q) => q.key === req.key);
			if (i >= 0) queue[i] = req;
			else queue.push(req);
		},
		dispatch,
		hasFocus: true,
		focus: noop,
		dom: {
			isConnected: true,
			ownerDocument: { defaultView: { requestAnimationFrame: () => 1, cancelAnimationFrame: noop, setTimeout: () => 1, clearTimeout: noop, navigator: {} } },
		},
	};
	Object.assign(overlay, {
		lineAnchorState: anchors, view, selection,
		lineWindowMeasure: { key: {}, read: () => null, write: () => overlay.lineWindowMeasured() },
		container: { getBoundingClientRect: () => ({ left: 0, top: 0, right: SIG.width, bottom: 900, width: SIG.width, height: 900 }) },
		inkInputPanX: () => 0, inkInputPanY: () => 0,
		pinchScaleNow: 1, pinchRefScale: null, pinchPreview: false,
		cssScale: 1, scale: 1, fontZoom: 1,
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		filePath: () => path,
		strokesHere: () => anchors.strokesFor(path, inlineInk.strokes(path)),
		endLiveGestureForHistory: noop, scheduleRepaint: noop, repaintPath: noop, redrawSelectionUI: noop, refreshStrip: noop,
		lineAnchorsMoved: noop, adoptStoredFontRef: noop, dropExtentBuild: noop, updateExtent: noop,
		currentIndexes: () => [], frontierCache: { invalidate: noop }, damage: { addRect: noop },
		spaceSnapshot: null, lineAnchorPassTimer: 0, lineDrawnAt: 0,
		frame: { end: noop, begin: noop, locked: false },
		retryCanvasOffReset: noop, releaseHeldFontRef: () => 1, replayDeferredResize: noop, stopFrameTicker: noop, hideEraserCursor: noop,
	});
	const cycle = () => {
		for (let round = 0; round < 10 && queue.length > 0; round++) {
			const now = queue.splice(0), reads = now.map((q) => q.read());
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
	const shown = (id: string) => {
		const s = strokeById(id);
		if (!s) return null;
		overlay.attachedGroups(path);
		const p = anchors.shownOf(s).points[0]!;
		return { x: p.x, y: p.y };
	};
	const pictureShown = () => {
		const i = pageImages(overlay, inlineInk).find((p) => p.id === PIC);
		return i ? { x: i.x, y: i.y, width: i.width, height: i.height } : null;
	};
	const owners = (id: string): AttachmentData[] => inlineInk.attachments(path).filter((a) => {
		const ids = isOpaqueAttachment(a) ? a.raw.strokeIds : a.strokeIds;
		return Array.isArray(ids) && ids.includes(id);
	});
	const rides = (): Ride[] => ties(inlineInk.attachments(path)).filter(isRide);
	const attach = async (ids: string[], images: string[] = []) => {
		selection.selectExactly(ids, images);
		expect(overlay.attachSelected(), "premise: Attach is offered").toBe(true);
		await flush();
		selection.clear();
	};
	const detach = async (ids: string[], images: string[] = []) => {
		selection.selectExactly(ids, images);
		expect(overlay.detachSelected(), "premise: Detach is offered").toBe(true);
		await flush();
		selection.clear();
	};
	const drag = async (dx: number, dy: number, ids: string[] = [], scale?: number) => {
		selection.selectExactly(ids, [PIC]);
		const box = overlay.selectionBounds()!;
		Object.assign(overlay, {
			dragBox: { box, size: selection.size }, dragIds: [...ids], dragTotal: { dx, dy },
			dragHistoryIdentity: inlineInk.captureHistoryIdentity(path),
		});
		expect(overlay.beginLassoSnapshot(overlay.strokesHere()), "premise: the grab holds the picture").toBe(true);
		if (scale !== undefined) {
			const gesture = beginTransform(box, "nw", handlePoints(box, 1).nw, 1);
			gesture.accepted = { ...gesture.accepted, scale };
			overlay.spaceSnapshot!.transform = { gesture, input: "pen", r: 1 };
		}
		overlay.commitLiveDrag();
		await flush();
		selection.clear();
	};
	const erase = async (x: number, y: number, whole: boolean) => {
		const index = new StrokeIndex();
		index.rebuild([...overlay.strokesHere()]);
		Object.assign(overlay, {
			mode: "erase", eraseWhole: whole, erasePieces: new Set<string>(), erased: [], eraseFrom: [...rec.strokes],
			strokeIndex: index, indexDirty: false, currentIndexes: () => [index],
		});
		overlay.eraseAt({ x, y, pressure: 1, timestamp: 1, tiltX: 0, tiltY: 0 });
		overlay.endPenGesture();
		await flush();
	};
	const step = async (command: StateCommand) => {
		expect(command({ state, dispatch }), "premise: there is a step to take").toBe(true);
		await flush();
	};
	return {
		path, overlay, selection, attach, detach, drag, erase, flush, shown, pictureShown, owners, rides, strokeById,
		undo: () => step(undo),
		redo: () => step(redo),
		depth: () => undoDepth(state),
		pins: () => pinsOf(inlineInk.attachments(path)),
		text: () => state.doc.toString(),
		line: (n: number) => state.doc.line(n).text,
		writes: () => ({ dispatches, persists }),
	};
}
type Rig = ReturnType<typeof rig>;

async function reopen(r: Rig): Promise<Rig> {
	const page = {
		...inlineInk.record(r.path).basePage!,
		images: [...inlineInk.images(r.path)], strokes: [...inlineInk.strokes(r.path)], attachments: [...inlineInk.attachments(r.path)],
	};
	const read = parsePage(serializePage(page), page.pageId);
	expect([read.recovered, read.damaged], "premise: the file reads back whole").toEqual([false, undefined]);
	const next = rig(r.text().split("\n"), read.data);
	next.overlay.resolveAttachedText(next.path);
	await next.flush();
	return next;
}

async function linkTo(r: Rig, ids: string[], whileOpen?: () => Promise<void>): Promise<Answer> {
	r.selection.selectExactly(ids);
	const p = r.overlay.linkSelected();
	expect(p, "premise: the link is offered for this selection").not.toBeNull();
	await r.flush();
	await whileOpen?.();
	const open = picks.open.shift();
	expect(open, "premise: the picker is open").toBeDefined();
	open!.resolve(TARGET);
	await r.flush();
	r.selection.clear();
	return p!;
}

const held = (r: Rig) => structuredClone({
	owners: r.owners("s"), points: r.strokeById("s")?.points, box: r.strokeById("s")?.bbox, ink: r.shown("s"), picture: r.pictureShown(),
});
type Held = ReturnType<typeof held>;

function expectHeld(r: Rig, was: Held, when: string): void {
	expect(r.owners("s"), `${when}: one record names the ink`).toHaveLength(1);
	expect(held(r), `${when}: the ink, its record and the picture are as they were`).toEqual(was);
}

const ROADS: [name: string, pinned: boolean, tieUp: (r: Rig) => Promise<void>][] = [
	["the lasso's Attach, the picture pinned to its line", true, (r) => r.attach(["s"], [PIC])],
	["the lasso's Attach, the picture's pin let go after", false, async (r) => {
		await r.attach(["s"], [PIC]);
		await r.detach([], [PIC]);
	}],
	["automatic attaching at the pen's lift", false, async (r) => {
		setAutoAttach(true);
		autoAttachLifted(r.overlay, r.path, [r.strokeById("s")!]);
		setAutoAttach(false);
		await r.flush();
	}],
];

async function onPicture(tieUp: (r: Rig) => Promise<void>, others: InkStroke[] = [], lines: readonly string[] = LINES, ink = inkOnIt()): Promise<Rig> {
	const r = rig(lines, { images: [picture()], strokes: [ink, ...others] });
	await tieUp(r);
	expect(r.rides().map((t) => [t.strokeIds, t.target.image]), "premise: the picture holds the ink").toEqual([[["s"], PIC]]);
	return r;
}
const lassoAttach = ROADS[0]![2];

describe("lasso link on ink a picture holds", () => {
	beforeEach(() => {
		notices.length = 0;
		picks.open.length = 0;
	});
	afterEach(() => {
		setAutoAttach(false);
		clearInkClipboard();
	});

	for (const [road, pinned, tieUp] of ROADS) describe(road, () => {
		it("the link text alone: one record, points and picture as they were, after Undo, Redo and a reopen too", async () => {
			const r = await onPicture(tieUp);
			expect(r.pins().has(PIC), "premise: the picture's pin").toBe(pinned);
			const was = held(r), text = r.text(), depth = r.depth();
			expect(await linkTo(r, ["s"]), "the link is made").toBe("linked");
			expect(r.line(2), "the link at the end of the ink's line").toBe(`second line ${LINK}`);
			const linked = r.text();
			expectHeld(r, was, "after the link");
			expect(r.depth(), "one step").toBe(depth + 1);
			await r.undo();
			expect(r.text(), "Undo takes the link text").toBe(text);
			expectHeld(r, was, "after Undo");
			await r.redo();
			expect(r.text(), "Redo puts it back").toBe(linked);
			expectHeld(r, was, "after Redo");
			const again = await reopen(r);
			expect(again.text(), "premise: the reopened note has the link").toBe(linked);
			expectHeld(again, was, "after a save and a reopen");
			expect(again.pins().has(PIC), "the picture's pin after the reopen").toBe(pinned);
		});

		const goings: [name: string, go: (r: Rig) => Promise<void>, pieces: number][] = [
			["Lasso Delete", async (r) => {
				r.selection.selectExactly(["s"]);
				expect(r.overlay.deleteSelectedInk(), "premise: the ink is deleted").toEqual({ kind: "deleted", count: 1 });
				await r.flush();
			}, 0],
			["Cut", async (r) => {
				r.selection.selectExactly(["s"]);
				expect(r.overlay.cutSelectedInk(), "premise: the ink is cut").toEqual({ kind: "cut", count: 1 });
				await r.flush();
			}, 0],
			["a whole erase", (r) => r.erase(280, 60, true), 0],
			["a partial erase", (r) => r.erase(280, 60, false), 2],
		];
		for (const [going, go, pieces] of goings) it(`${going} of the linked ink, then Undo: the ink is back on the picture and the link stands; the next Undo takes the link`, async () => {
			const r = await onPicture(tieUp);
			const was = held(r), text = r.text();
			expect(await linkTo(r, ["s"]), "premise: the link is made").toBe("linked");
			const linked = r.text(), depth = r.depth();
			const gone = async (when: string) => {
				expect(r.strokeById("s"), `${when}: the ink is gone`).toBeUndefined();
				const left = inlineInk.strokes(r.path);
				expect(left, `${when}: what is left of it`).toHaveLength(pieces);
				for (const s of left) expect(r.owners(s.id), `${when}: one record names each piece`).toHaveLength(1);
				expect(r.owners("s"), `${when}: no record names the ink that is gone`).toEqual([]);
				expect(r.text(), `${when}: the link stands`).toBe(linked);
			};
			await go(r);
			expect(r.depth(), `${going} is one step`).toBe(depth + 1);
			expect(r.strokeById("s"), `premise: ${going} took the ink`).toBeUndefined();
			await r.undo();
			expect(inlineInk.strokes(r.path).map((s) => s.id), "Undo brings the ink back").toEqual(["s"]);
			expect(r.text(), "and leaves the link").toBe(linked);
			expectHeld(r, was, `after Undo of ${going}`);
			await r.undo();
			expect(r.text(), "the next Undo takes the link").toBe(text);
			expectHeld(r, was, "after Undo of the link");
			await r.redo();
			expect(r.text(), "Redo puts the link back").toBe(linked);
			expectHeld(r, was, "after Redo of the link");
			await r.redo();
			await gone(`after Redo of ${going}`);
		});

		it("the picture moved before the link: Undo of the link leaves the ink where it showed, after a reopen too", async () => {
			const r = await onPicture(tieUp);
			const first = held(r);
			await r.drag(40, 40);
			const was = held(r), text = r.text();
			expect(was.ink, "premise: the ink went with the picture").toEqual({ x: first.ink!.x + 40, y: first.ink!.y + 40 });
			expect(r.rides()[0]!.shown, "premise: the picture's record keeps the move").toEqual({ dx: 40, dy: 40 });
			expect(was.points, "premise: the move left the stored points").toEqual(first.points);
			expect(await linkTo(r, ["s"]), "the link is made").toBe("linked");
			expect(r.line(3), "the link on the line under the ink where it shows").toBe(`third line here ${LINK}`);
			expect(r.shown("s"), "the link moves no ink").toEqual(was.ink);
			await r.undo();
			expect(r.text(), "Undo takes the link").toBe(text);
			expect(r.shown("s"), "Undo of the link moves no ink").toEqual(was.ink);
			expectHeld(r, was, "after Undo of the link");
			expectHeld(await reopen(r), was, "after Undo of the link and a reopen");
			await r.redo();
			expectHeld(r, was, "after Redo of the link");
			expectHeld(await reopen(r), was, "after Redo of the link and a reopen");
			await r.undo();
			await r.undo();
			expectHeld(r, first, "after Undo of the picture's move");
		});

		const changes: [name: string, change: (r: Rig) => Promise<void>, ink: "with it" | "stays" | "gone"][] = [
			["moved", (r) => r.drag(30, 20), "with it"],
			["moved with its ink selected", (r) => r.drag(30, 20, ["s"]), "with it"],
			["resized", (r) => r.drag(0, 0, [], 0.5), "with it"],
			["deleted with its ink", async (r) => {
				r.selection.selectExactly(["s"], [PIC]);
				expect(r.overlay.deleteSelectedInk(), "the picture and the ink are deleted").toEqual({ kind: "deleted", count: 2 });
				await r.flush();
			}, "gone"],
			["deleted alone", async (r) => {
				r.selection.selectExactly([], [PIC]);
				expect(r.overlay.deleteSelectedInk(), "the picture is deleted").toEqual({ kind: "deleted", count: 1 });
				await r.flush();
			}, "stays"],
		];
		for (const [name, change, ink] of changes) it(`after the link the picture is ${name}: the ink ${ink === "with it" ? "goes with it" : ink}, Undo brings both back`, async () => {
			const r = await onPicture(tieUp);
			const was = held(r), text = r.text();
			expect(await linkTo(r, ["s"]), "premise: the link is made").toBe("linked");
			const linked = r.text(), depth = r.depth();
			await change(r);
			const now = held(r);
			const check = (h: Held, when: string) => {
				if (ink === "with it") {
					const dx = h.picture!.x - was.picture!.x, dy = h.picture!.y - was.picture!.y;
					expect(dx > 0 && dy > 0, `${when}: the picture's corner moved`).toBe(true);
					expect(h.ink, `${when}: the ink went with it`).toEqual({ x: was.ink!.x + dx, y: was.ink!.y + dy });
				} else {
					expect(h.picture, `${when}: the picture is gone`).toBeNull();
					expect(h.ink, `${when}: the ink ${ink}`).toEqual(ink === "gone" ? null : was.ink);
				}
				expect(h.owners.length <= 1, `${when}: no second record names the ink`).toBe(true);
			};
			check(now, "after it");
			expect(r.depth(), "one step").toBe(depth + 1);
			await r.undo();
			expect(r.text(), "Undo leaves the link").toBe(linked);
			expectHeld(r, was, "after Undo");
			await r.redo();
			check(held(r), "after Redo");
			await r.undo();
			await r.undo();
			expect(r.text(), "the Undo after it takes the link").toBe(text);
			expectHeld(r, was, "after Undo of the link");
		});
	});

	it("the picture's ink and a free stroke selected together: the link text alone, the free stroke in no record", async () => {
		const r = await onPicture(lassoAttach, [freeBy("f", 2)]);
		const was = held(r), text = r.text(), free = structuredClone(r.strokeById("f")!.points);
		const check = (when: string) => {
			expectHeld(r, was, when);
			expect(r.owners("f"), `${when}: the free stroke is in no record`).toEqual([]);
			expect(r.strokeById("f")!.points, `${when}: the free stroke has not moved`).toEqual(free);
		};
		expect(await linkTo(r, ["s", "f"]), "the link is made").toBe("linked");
		expect(r.line(2), "the link at the end of the ink's line").toBe(`second line ${LINK}`);
		check("after the link");
		await r.undo();
		expect(r.text(), "Undo takes the link").toBe(text);
		check("after Undo");
		await r.redo();
		check("after Redo");
	});

	it("the ink goes on the picture while the picker is open: the link text alone", async () => {
		const r = rig(LINES, { images: [picture()], strokes: [inkOnIt()] });
		let was: Held | undefined;
		const answer = await linkTo(r, ["s"], async () => {
			expect(r.owners("s"), "premise: free when the link was asked for").toEqual([]);
			await r.attach(["s"], [PIC]);
			expect(r.rides(), "premise: on the picture at the choice").toHaveLength(1);
			was = held(r);
		});
		expect(answer, "the link is made").toBe("linked");
		expect(r.line(2), "the link at the end of the ink's line").toBe(`second line ${LINK}`);
		expectHeld(r, was!, "after the link");
		await r.undo();
		expect(r.line(2), "Undo takes the link").toBe("second line");
		expectHeld(r, was!, "after Undo");
	});

	it("ink taken off a picture that was moved: the link text alone, and Undo of the link moves no ink", async () => {
		const r = await onPicture(lassoAttach);
		await r.drag(40, 40);
		await r.detach(["s"]);
		expect(r.rides().map((t) => t.target.image), "premise: off the picture, its record kept for the move").toEqual([""]);
		const was = held(r);
		expect(await linkTo(r, ["s"]), "the link is made").toBe("linked");
		expect(r.line(3), "the link on the line under the ink where it shows").toBe(`third line here ${LINK}`);
		expectHeld(r, was, "after the link");
		await r.undo();
		expectHeld(r, was, "after Undo");
		expectHeld(await reopen(r), was, "after Undo and a reopen");
	});

	describe("no room for the link on the line", () => {
		async function expectRefused(r: Rig, ids: string[]): Promise<void> {
			const text = r.text(), before = r.writes(), list = structuredClone([...inlineInk.attachments(r.path)]), ink = structuredClone([...inlineInk.strokes(r.path)]);
			expect(await linkTo(r, ids), "the link is refused").toBe("refused");
			expect(notices, "with the room notice").toEqual([LINK_STRINGS.noRoom]);
			expect(r.text(), "the note's text is unchanged").toBe(text);
			expect(r.writes(), "nothing is dispatched or saved").toEqual(before);
			expect(inlineInk.attachments(r.path), "no record is made or changed").toEqual(list);
			expect(inlineInk.strokes(r.path), "no ink is changed").toEqual(ink);
		}

		it("the picture's ink and the free stroke below it selected together: refused, nothing written", async () => {
			const above = strokeOf("s", [[220, 54], [260, 58], [300, 54], [340, 58]]);
			const r = await onPicture(lassoAttach, [freeBy("f", 4)], [LINES[0]!, LINES[1]!, TIGHT, "fourth line", "fifth line"], above);
			expect(r.strokeById("s")!.bbox.y + r.strokeById("s")!.bbox.height < 2 * LH, "premise: the picture's ink ends above line 3").toBe(true);
			await expectRefused(r, ["s", "f"]);
		});

		it("the picture's ink alone, no other ink in the note: refused, nothing written", async () => {
			const r = await onPicture(lassoAttach, [], [LINES[0]!, TIGHT, "third line here", "fourth line"]);
			await expectRefused(r, ["s"]);
		});

		it("control: the picture's ink, free ink below: refused, nothing written", async () => {
			const r = await onPicture(lassoAttach, [freeBy("f", 4)], [LINES[0]!, TIGHT, "third line here", "fourth line"]);
			await expectRefused(r, ["s"]);
		});
	});

	describe("control", () => {
		it("free ink alone beside a picture still gets its record and the link mark", async () => {
			const r = rig(LINES, { images: [picture()], strokes: [inkOnIt(), freeBy("f", 2)] });
			await lassoAttach(r);
			const was = held(r), text = r.text();
			expect(await linkTo(r, ["f"]), "the link is made").toBe("linked");
			const [record, ...more] = r.owners("f");
			expect(more, "one record").toEqual([]);
			expect((record as AttachmentRecord).target.text, "tied to the link's line").toBe(`second line ${LINK}`);
			expect(targetsNote(record as AttachmentRecord), "the link mark").toBe(true);
			expectHeld(r, was, "the picture's ink");
			await r.undo();
			expect([r.text(), r.owners("f")], "one Undo takes both").toEqual([text, []]);
		});

		it("a text group's ink still gets the link text alone", async () => {
			const r = rig(LINES, { images: [picture()], strokes: [inkOnIt(), freeBy("f", 2)] });
			await r.attach(["f"]);
			const group = structuredClone(r.owners("f"));
			expect(group, "premise: one text group").toHaveLength(1);
			expect(await linkTo(r, ["f"]), "the link is made").toBe("linked");
			expect(r.line(2), "the link at the end of the ink's line").toBe(`second line ${LINK}`);
			expect(r.owners("f"), "still one record").toHaveLength(1);
			const now = r.owners("f")[0] as AttachmentRecord, was = group[0] as AttachmentRecord;
			expect([now.id, now.strokeIds, now.target.text, now.ref, targetsNote(now)], "the group as it was").toEqual([was.id, was.strokeIds, was.target.text, was.ref, false]);
		});

		it("the picture's ink and a text group's ink selected together: the link text alone, each keeps its one record", async () => {
			const r = await onPicture(lassoAttach, [freeBy("f", 2)]);
			await r.attach(["f"]);
			const was = held(r), group = r.owners("f")[0] as AttachmentRecord;
			expect(group.v, "premise: a text group").toBe(1);
			const check = (when: string) => {
				expectHeld(r, was, when);
				expect(r.owners("f").map((a) => a.id), `${when}: the group keeps its ink`).toEqual([group.id]);
			};
			expect(await linkTo(r, ["s", "f"]), "the link is made").toBe("linked");
			check("after the link");
			await r.undo();
			check("after Undo");
		});

		it("Attach to text on the picture's ink still takes it off the picture", async () => {
			const r = await onPicture(lassoAttach);
			await r.drag(40, 40);
			const shown = r.shown("s");
			await r.attach(["s"]);
			expect(r.rides(), "the picture holds it no more").toEqual([]);
			expect(r.owners("s"), "one record").toHaveLength(1);
			expect((r.owners("s")[0] as AttachmentRecord).v, "a text group").toBe(1);
			expect(r.shown("s"), "nothing shown moves").toEqual(shown);
			await r.undo();
			expect(r.rides().map((t) => t.target.image), "Undo puts it back on the picture").toEqual([PIC]);
			expect(r.shown("s"), "and nothing shown moves").toEqual(shown);
		});
	});
});
