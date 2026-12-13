/**
 * An erase across free ink and an attached member, the
 * page id write's hold, then undo and redo. Bounds b (after the undo each stroke stands where its pieces stood), c (redo
 * puts the pieces back there; a second undo as b), d (a piece gone or changed, or one stroke's pieces carried apart, puts
 * nothing back), and the reload cell (a reload between the erase and the undo puts nothing back in part).
 *
 * Rig: the cell in Row27L5EraseHoldUndo.test.ts, copied, with the note's file held in `file` so a reload reads
 * what the erase left. Mirrored as there: the pen-up branch that builds the erase's step, moveNoteInk's two store lines.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Notice: class {
			hide(): void {
				/* no-op */
			}
		},
	};
});

import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { eraseRemovalIndices, invertInkOp, type InkOp } from "./InkHistory";
import { carryLeftAs } from "./InkOverlayOps";
import { cutSource } from "./InlineInkStoreCommit";
import { isOpaqueAttachment, targetAt, type AttachmentData, type AttachmentRecord } from "./InkAttachments";
import type { InlineInkHost } from "./InlineInkStore";
import { emptyPage, type ParseResult } from "../model/PageData";
import type { InkPoint, InkStroke } from "../ink/Stroke";
import { resetTipModeForTest } from "./TipMode";

type Fields = Record<string, any>;
type Replace = Extract<InkOp, { type: "replace" }>;
const noop = (): undefined => undefined;
let serial = 0;
const made: Fields[] = [];
const paths = new Set<string>();
const DY = 24;
const SHOWN = { dx: 6, dy: 12 };

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetTipModeForTest();
});
afterEach(() => {
	for (const o of made.splice(0)) {
		try { (o.destroy as () => void)(); } catch { /* inert rig: teardown of unmounted parts */ }
	}
	for (const p of paths) inlineInk.handleDelete(p);
	paths.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function stroke(id: string, x: number, y: number): InkStroke {
	const points = [];
	for (let i = 0; i <= 10; i++) points.push({ x: x + i * 4, y: y + (i % 2) * 6, pressure: 0.5, t: i * 8 });
	return { id, tool: "pen", color: "#000000", width: 2, points, bbox: { x, y, width: 40, height: 6 }, createdAt: 0 };
}
/** Where the rig first put stroke `i`. */
const origin = (i: number): InkStroke => stroke(`s${i}`, (i % 4) * 60, Math.floor(i / 4) * 40);

function pane(path: () => string, text: string) {
	const win = {
		requestAnimationFrame: () => 1, cancelAnimationFrame: noop, setTimeout: () => 0, clearTimeout: noop,
		devicePixelRatio: 1, getComputedStyle: () => ({ fontSize: "16px" }),
	};
	const classList = { add: noop, remove: noop, contains: () => false, toggle: noop };
	const view = {
		dom: { isConnected: true, ownerDocument: { defaultView: win }, parentElement: null },
		scrollDOM: { addEventListener: noop, removeEventListener: noop, classList },
		contentDOM: {},
		state: { field: () => undefined, doc: Text.of(text.split("\n")) },
	};
	const o = new InkOverlayPlugin(view as never) as unknown as Fields;
	made.push(o);
	Object.assign(o, {
		container: { remove: noop, setCssStyles: noop, getBoundingClientRect: () => ({ width: 0, height: 0 }) }, scale: 1, cssScale: 1,
		committedCanvas: { width: 0 },
		filePath: path,
		camera: { screenToWorld: (x: number, y: number) => ({ x, y }), snapshot: { x: 0, y: 0, zoom: 1 } },
		redrawSelectionUI: noop,
		dispatchInk: noop,
		refreshStrip: noop,
		retirePanSettle: noop,
		indexDirty: true,
		wet: { clear: noop }, highlightWet: { clear: noop }, highlightWetCanvas: { setCssStyles: noop },
		tail: { clearAll: noop, clear: noop, prepareLive: noop }, cssWidth: 800, cssHeight: 600,
	});
	return o;
}

/** Twelve strokes, s5 and s6 one attached group; the pane's follow measured. `file` is what a read of the note's file gets. */
async function rig() {
	const path = `row27-l5-e1-${++serial}.md`;
	paths.add(path);
	const pageId = `row27-l5-e1-id-${serial}`;
	const doc = "A line of words here.";
	const group: AttachmentRecord = {
		v: 1, id: "g", strokeIds: ["s5", "s6"], target: targetAt(doc, 2, 6, "range"), ref: { x: 0, y: 40 },
		layout: { width: 800, font: 16 }, probe: { id: "s5", x: 60, y: 40 },
	};
	const file: { strokes: InkStroke[]; attachments: AttachmentData[] } = {
		strokes: Array.from({ length: 12 }, (_, i) => origin(i)), attachments: [group],
	};
	inlineInk.attachHost({
		readPageId: (p) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (): Promise<ParseResult> => {
			const page = emptyPage(pageId);
			page.surface = "inline";
			page.strokes = structuredClone(file.strokes);
			page.attachments = structuredClone(file.attachments);
			return { data: page, recovered: false };
		},
		scheduleSidecar() {},
		scheduleSidecarNow: async () => {},
		notify() {},
	});
	await inlineInk.ensureLoaded(path);
	const o = pane(() => path, doc);
	const follow = (o.lineAnchors as Fields).follow as Fields;
	follow.setList(inlineInk.attachments(path));
	follow.measure({ inView: () => true, refAt: () => ({ x: group.ref.x + SHOWN.dx, y: group.ref.y + SHOWN.dy }), blockTop: () => 0 });
	return {
		path, o, file,
		ids: () => inlineInk.strokes(path).map((s) => s.id),
		members: () => inlineInk.attachments(path).flatMap((a) => (isOpaqueAttachment(a) ? [] : [...a.strokeIds])),
		/** The note's file as a save would leave it now. */
		saved: () => { file.strokes = structuredClone([...inlineInk.strokes(path)]); file.attachments = structuredClone([...inlineInk.attachments(path)]); },
	};
}
type Rig = Awaited<ReturnType<typeof rig>>;

const sample = (x: number, y: number) => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });

/** One erase gesture down the middle of each target and along each of `whole` where this pane shows it, and its step as pen-up builds and dispatchInk stamps it. */
function erase(r: Rig, targets: readonly string[], whole: readonly string[] = []): Replace {
	const o = r.o;
	(o.erasePieces as Set<string>).clear();
	Object.assign(o, { mode: "erase", erased: [], eraseWhole: false, eraseFrom: [...inlineInk.strokes(r.path)], eraseHistoryIdentity: inlineInk.captureHistoryIdentity(r.path) });
	const at = new Map((o.noteStrokes(r.path) as InkStroke[]).map((s) => [s.id, s] as const));
	for (const id of targets) {
		const b = at.get(id)?.bbox;
		if (!b) continue;
		const x = b.x + b.width / 2;
		for (let y = b.y - 2; y <= b.y + b.height + 2; y += 2) o.eraseAt(sample(x, y));
	}
	for (const id of whole) {
		const b = at.get(id)?.bbox;
		if (!b) continue;
		for (let x = b.x - 2; x <= b.x + b.width + 2; x += 2) o.eraseAt(sample(x, b.y + b.height / 2));
	}
	const erased = o.erased as Array<{ stroke: InkStroke; index: number }>, eraseFrom = o.eraseFrom as InkStroke[];
	Object.assign(o, { mode: "ink", erased: [], eraseFrom: [], eraseHistoryIdentity: null });
	const inserted: InkStroke[] = [], insertedAt: number[] = [];
	inlineInk.strokes(r.path).forEach((st, i) => {
		if ((o.erasePieces as Set<string>).has(st.id)) { inserted.push(st); insertedAt.push(i); }
	});
	(o.erasePieces as Set<string>).clear();
	const removed = erased.map((e) => e.stroke);
	const removedAt = eraseRemovalIndices(eraseFrom, erased);
	return (o.stampInkIdentity as (op: InkOp) => InkOp)({ type: "replace", path: r.path, removed, removedAt, inserted, insertedAt }) as Replace;
}

/** The page id write's hold, as moveNoteInk (InkOverlayReload.ts:366-372): every stroke but the members moved by dy, and carried. */
function hold(r: Rig, dy: number): string[] {
	const members = new Set(r.members());
	const ids = inlineInk.strokes(r.path).filter((s) => !members.has(s.id)).map((s) => s.id);
	inlineInk.moveStrokes(r.path, ids, 0, dy);
	carryLeftAs(r.path, ids, 0, dy);
	return ids;
}

const piecesOf = (r: Rig, id: string): string[] => r.ids().filter((x) => x !== id && cutSource(inlineInk.record(r.path), x) === id);
const pointsOf = (r: Rig, id: string): InkPoint[] | null => inlineInk.strokes(r.path).find((s) => s.id === id)?.points.map((p) => ({ ...p })) ?? null;
const xy = (pts: readonly InkPoint[] | null): Array<[number, number]> | null => pts?.map((p) => [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100]) ?? null;
const shifted = (s: InkStroke, dy: number): Array<[number, number]> => xy(s.points.map((p) => ({ ...p, y: p.y + dy })))!;
const apply = (r: Rig, op: InkOp): void => (r.o.applyInkOp as (op: InkOp) => void)(op);
const log = (label: string, data: unknown): void => console.log(`[R27-L5 e1 ${label}] ` + JSON.stringify(data));

/** Erase s1 (free) and s5 (a member), the hold; the reads on the way. */
async function cutAndHold(withHold = true) {
	const r = await rig();
	const step = erase(r, ["s1", "s5"]);
	const pieces1 = piecesOf(r, "s1"), pieces5 = piecesOf(r, "s5");
	const moved = withHold ? hold(r, DY) : [];
	const heldAt = Object.fromEntries([...pieces1, ...pieces5].map((id) => [id, xy(pointsOf(r, id))]));
	return { r, step, pieces1, pieces5, moved, heldAt };
}

describe("row 27 L5 (e1): undo and redo of an erase put each stroke where its pieces stood", () => {
	it("b: after the undo s1 stands moved by the hold, s5 (a member) not, and no piece stays", async () => {
		const { r, step, pieces1, pieces5, moved } = await cutAndHold();
		expect([pieces1.length > 0, pieces5.length > 0, pieces1.every((p) => moved.includes(p)), pieces5.some((p) => moved.includes(p))], "premise: both cut; the hold moved s1's pieces, none of s5's").toEqual([true, true, true, false]);
		apply(r, invertInkOp(step));
		const after = { ids: r.ids(), s1: xy(pointsOf(r, "s1")), s5: xy(pointsOf(r, "s5")), pieces1: piecesOf(r, "s1"), pieces5: piecesOf(r, "s5"), members: r.members() };
		log("b undo", after);
		expect.soft([after.ids.includes("s1"), after.ids.includes("s5"), after.pieces1, after.pieces5], "undo: both back, no piece left").toEqual([true, true, [], []]);
		expect.soft(after.s1, "undo: s1 where its pieces stood, the hold's dy on").toEqual(shifted(origin(1), DY));
		expect.soft(after.s5, "undo: s5 where its pieces stood, not moved").toEqual(shifted(origin(5), 0));
	});

	it("c: redo puts the pieces back where they stood; a second undo as b", async () => {
		const { r, step, pieces1, pieces5, heldAt } = await cutAndHold();
		const undo = invertInkOp(step), redo = invertInkOp(undo), undo2 = invertInkOp(redo);
		apply(r, undo);
		apply(r, redo);
		const afterRedo = { ids: r.ids(), at: Object.fromEntries([...pieces1, ...pieces5].map((id) => [id, xy(pointsOf(r, id))])) };
		apply(r, undo2);
		const afterUndo2 = { ids: r.ids(), s1: xy(pointsOf(r, "s1")), s5: xy(pointsOf(r, "s5")), pieces1: piecesOf(r, "s1"), pieces5: piecesOf(r, "s5") };
		log("c redo, undo2", { afterRedo, afterUndo2 });
		expect.soft([afterRedo.ids.includes("s1"), afterRedo.ids.includes("s5"), [...pieces1, ...pieces5].every((p) => afterRedo.ids.includes(p))], "redo: s1 and s5 cut again, every piece back").toEqual([false, false, true]);
		expect.soft(afterRedo.at, "redo: each piece where it stood after the hold").toEqual(heldAt);
		expect.soft([afterUndo2.ids.includes("s1"), afterUndo2.ids.includes("s5"), afterUndo2.pieces1, afterUndo2.pieces5], "second undo: both back, no piece").toEqual([true, true, [], []]);
		expect.soft([afterUndo2.s1, afterUndo2.s5], "second undo: s1 moved by the hold, s5 not").toEqual([shifted(origin(1), DY), shifted(origin(5), 0)]);
	});

	const spent = (label: string, spoil: (r: Rig, pieces1: string[], pieces5: string[]) => void) => async () => {
		const { r, step, pieces1, pieces5 } = await cutAndHold();
		spoil(r, pieces1, pieces5);
		const before = r.ids();
		apply(r, invertInkOp(step));
		const after = r.ids();
		log(`d ${label}`, { before, after });
		expect.soft([after.includes("s1"), after.includes("s5")], `d ${label}: neither stroke back`).toEqual([false, false]);
		expect.soft(after, `d ${label}: the note unchanged`).toEqual(before);
	};
	it("d: a piece of s5 gone since the step puts nothing back", spent("gone", (r, _p1, p5) => { inlineInk.applyRemove(r.path, [p5[0]!]); }));
	it("d: a piece of s1 changed since the step (moved, no carry) puts nothing back", spent("changed", (r, p1) => { inlineInk.moveStrokes(r.path, [p1[0]!], 3, 0); }));
	it("d: s1's pieces carried apart puts nothing back", spent("apart", (r, p1) => {
		inlineInk.moveStrokes(r.path, [p1[0]!], 0, 10);
		carryLeftAs(r.path, [p1[0]!], 0, 10);
	}));

	it.each(["kept", "swapped"] as const)("reload (%s record) between the erase and the undo, carries differ: nothing comes back in part", async (kind) => {
		const r = await rig();
		const step = erase(r, ["s1", "s5"]);
		const pieces1 = piecesOf(r, "s1"), pieces5 = piecesOf(r, "s5");
		r.saved();
		const recBefore = inlineInk.record(r.path);
		if (kind === "kept") await inlineInk.reloadExternal(r.path);
		else { inlineInk.handleDelete(r.path); await inlineInk.ensureLoaded(r.path); }
		const sameRecord = inlineInk.record(r.path) === recBefore;
		const moved = hold(r, DY);
		const before = r.ids();
		const resolves = (r.o.opPath as (op: InkOp) => string | null)(invertInkOp(step));
		apply(r, invertInkOp(step));
		const after = r.ids();
		const back = [after.includes("s1"), after.includes("s5")], left = [...pieces1, ...pieces5].filter((p) => after.includes(p));
		log(`reload ${kind}`, { sameRecord, cutMapKept: piecesOf(r, "s1").length > 0 || back[0], resolves, movedPieces1: pieces1.filter((p) => moved.includes(p)), movedPieces5: pieces5.filter((p) => moved.includes(p)), before, after, s1: xy(pointsOf(r, "s1")), s5: xy(pointsOf(r, "s5")) });
		expect([pieces1.length > 0, pieces5.length > 0, pieces1.every((p) => moved.includes(p)), pieces5.some((p) => moved.includes(p))], "premise: both cut; carries differ (the hold moved s1's pieces, none of s5's)").toEqual([true, true, true, false]);
		const whole = (back[0] && back[1] && left.length === 0) || (!back[0] && !back[1] && JSON.stringify(after) === JSON.stringify(before));
		expect.soft({ back, left, whole }, "whole or not at all").toMatchObject({ whole: true });
	});

	// s2 (free) taken whole by the ring, no piece left, in the gesture that cuts s1 (free) and s5 (a member).
	it.each(["hold", "no hold"] as const)("a stroke taken whole beside the cuts, %s, then undo: whole or not at all, each where it belongs", async (arm) => {
		const r = await rig();
		const step = erase(r, ["s1", "s5"], ["s2"]);
		const pieces1 = piecesOf(r, "s1"), pieces5 = piecesOf(r, "s5");
		const afterErase = r.ids();
		const moved = arm === "hold" ? hold(r, DY) : [];
		const note = () => inlineInk.strokes(r.path).map((s) => [s.id, xy(s.points)] as const);
		const before = note();
		apply(r, invertInkOp(step));
		const after = note(), ids = after.map(([id]) => id);
		const back = { s1: ids.includes("s1"), s2: ids.includes("s2"), s5: ids.includes("s5") };
		const left = [...pieces1, ...pieces5].filter((p) => ids.includes(p));
		const unchanged = JSON.stringify(after) === JSON.stringify(before);
		const dy = arm === "hold" ? DY : 0;
		const at = { s1: xy(pointsOf(r, "s1")), s2: xy(pointsOf(r, "s2")), s5: xy(pointsOf(r, "s5")) };
		const want = { s1: shifted(origin(1), dy), s2: shifted(origin(2), dy), s5: shifted(origin(5), 0) };
		log(`whole ${arm}`, {
			removed: step.removed.map((s) => s.id), inserted: step.inserted.map((s) => s.id), pieces1, pieces5,
			movedPieces1: pieces1.filter((p) => moved.includes(p)), movedPieces5: pieces5.filter((p) => moved.includes(p)),
			back, left, unchanged, at, s3: xy(pointsOf(r, "s3")), members: r.members(),
		});
		expect([
			[...step.removed.map((s) => s.id)].sort(), step.inserted.length === pieces1.length + pieces5.length, pieces1.length > 0, pieces5.length > 0,
			afterErase.includes("s2"), pieces1.every((p) => moved.includes(p) === (arm === "hold")), pieces5.some((p) => moved.includes(p)),
		], "premise: s1 and s5 cut, s2 taken whole with no piece; the hold moved s1's pieces, none of s5's").toEqual([
			["s1", "s2", "s5"], true, true, true, false, true, false,
		]);
		const allBack = back.s1 && back.s2 && back.s5 && left.length === 0, noneBack = !back.s1 && !back.s2 && !back.s5 && unchanged;
		expect.soft({ allBack, noneBack }, "whole or not at all").not.toEqual({ allBack: false, noneBack: false });
		if (allBack) expect.soft(at, "each back where it belongs: free ink with the hold's dy, the member not").toEqual(want);
		if (arm === "no hold") expect.soft(allBack, "control: with no hold the undo puts all three back").toBe(true);
	});

	/** Cut `cut`, take `whole` whole, the hold, undo; the premise checked; what came back, and where each belongs. */
	async function wholeHold(label: string, cut: readonly string[], whole: readonly string[]) {
		const r = await rig();
		const memberAtStart = new Set(r.members());
		const step = erase(r, cut, whole);
		const pieces = Object.fromEntries(cut.map((id) => [id, piecesOf(r, id)] as const));
		const afterErase = r.ids(), membersAfterErase = r.members();
		const moved = hold(r, DY);
		const note = () => inlineInk.strokes(r.path).map((s) => [s.id, xy(s.points)] as const);
		const before = note();
		apply(r, invertInkOp(step));
		const after = note(), ids = after.map(([id]) => id);
		const all = [...cut, ...whole];
		const back = Object.fromEntries(all.map((id) => [id, ids.includes(id)] as const));
		const left = Object.values(pieces).flat().filter((p) => ids.includes(p));
		const unchanged = JSON.stringify(after) === JSON.stringify(before);
		const at = Object.fromEntries(all.map((id) => [id, xy(pointsOf(r, id))] as const));
		const want = Object.fromEntries(all.map((id) => [id, shifted(origin(Number(id.slice(1))), memberAtStart.has(id) ? 0 : DY)] as const));
		const movedPieces = Object.fromEntries(cut.map((id) => [id, pieces[id]!.filter((p) => moved.includes(p))] as const));
		log(label, {
			removed: step.removed.map((s) => s.id), inserted: step.inserted.map((s) => s.id), pieces, movedPieces,
			back, left, unchanged, at, want, membersAfterErase, members: r.members(),
		});
		expect([
			step.removed.map((s) => s.id).sort(), step.inserted.length === Object.values(pieces).flat().length,
			cut.every((id) => pieces[id]!.length > 0), whole.some((id) => afterErase.includes(id)),
			cut.every((id) => pieces[id]!.every((p) => moved.includes(p) === !memberAtStart.has(id))),
		], "premise: each cut stroke cut, each whole one gone with no piece; the hold moved free pieces, no member's").toEqual([
			[...all].sort(), true, true, false, true,
		]);
		const allBack = all.every((id) => back[id]) && left.length === 0, noneBack = all.every((id) => !back[id]) && unchanged;
		return { allBack, noneBack, at, want };
	}
	type WholeRow = [string, string[], string[]];

	// Hold arm: a member taken whole beside a cut free stroke (C); control, a free stroke taken whole beside one (G).
	const placedRows: WholeRow[] = [
		["C", ["s1"], ["s6"]],
		["G", ["s1"], ["s2"]],
	];
	it.each(placedRows)("row %s: cut %j, taken whole %j, hold, then undo: whole or not at all, each where it belongs", async (row, cut, whole) => {
		const w = await wholeHold(`row ${row} hold`, cut, whole);
		expect.soft({ allBack: w.allBack, noneBack: w.noneBack }, "whole or not at all").not.toEqual({ allBack: false, noneBack: false });
		if (w.allBack) expect.soft(w.at, "each back where it belongs: free ink with the hold's dy, a member not").toEqual(w.want);
	});

	// Hold arm: a free stroke taken whole alone (A), or beside a cut member (B), comes back without the hold's dy. Whole or not
	// at all holds; each where it belongs is the expected fail.
	const limitRows: WholeRow[] = [
		["A", [], ["s2"]],
		["B", ["s5"], ["s2"]],
	];
	it.each(limitRows)("row %s: cut %j, taken whole %j, hold, then undo: whole or not at all, no piece left", async (row, cut, whole) => {
		const w = await wholeHold(`row ${row} hold`, cut, whole);
		expect.soft({ allBack: w.allBack, noneBack: w.noneBack }, "whole or not at all").not.toEqual({ allBack: false, noneBack: false });
	});
	for (const [row, cut, whole] of limitRows) {
		it.fails(`row ${row} place: cut ${JSON.stringify(cut)}, taken whole ${JSON.stringify(whole)}, hold, then undo: each where it belongs`, async () => {
			const w = await wholeHold(`row ${row} place`, cut, whole);
			expect(w.at, "each back where it belongs: free ink with the hold's dy, a member not").toEqual(w.want);
		});
	}
});
