/**
 * Erase, hold, undo: an erase
 * across free ink and an attached member, then the page id write's hold, then undo: the erased ink may not come back.
 *
 * Steps: a note of twelve strokes, s5 and s6 an attached group. The pane's own follow is measured (attachTapRig style:
 * follow.setList, then follow.measure with a fake FollowMeasure), so the group reads 6 right and 12 down of its record and
 * noteStrokes shows s5 there. One erase gesture cuts s1 (free) and s5 (a member). The page id write's hold then moves every
 * stroke but the groups' members by dy and carries them (InkOverlayReload.ts:366-372 moveNoteInk: moveStrokes, then
 * carryLeftAs). Undo of the erase.
 * Bound: undo puts s1 and s5 back whole, and none of their pieces stays.
 * Red as named: pen-up sends one replace op for the whole gesture (InkOverlayPenPath.ts:950-959); its undo is a replace whose
 * removed list is the pieces; s1's pieces were carried by dy, s5's (members) by nothing, so replaceCarry
 * (InkOverlayOps.ts:97-108) reads them as carried apart and returns null, and a null carry makes applyInkOp return with
 * nothing put back (InkOverlayOps.ts:282-283).
 *
 * Controls: the same cut with no hold; free ink only (s1) with the hold; a member only (s5) with the hold.
 *
 * Real: InkOverlayPlugin (eraseAt, noteStrokes, stampInkIdentity, applyInkOp), the pane's LineAnchors and AttachFollow
 * (setList, measure), the store, invertInkOp, carryLeftAs. Mirrored: the pen-up branch that builds the erase's replace step
 * (InkOverlayPenPath.ts:941-959), moveNoteInk's two store lines (not exported, runs inside the editor's scroll handler), and
 * the layout reads behind the follow measure (inView, refAt, blockTop). The pane is LiveEraseAfterWipeElsewhere.test.ts's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import { isOpaqueAttachment, targetAt, type AttachmentRecord } from "./InkAttachments";
import type { InlineInkHost } from "./InlineInkStore";
import { emptyPage, type ParseResult } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { resetTipModeForTest } from "./TipMode";

type Fields = Record<string, any>;
const noop = (): undefined => undefined;
let serial = 0;
const made: Fields[] = [];
const paths = new Set<string>();
const DY = 24;
/** Where the measured follow shows the group: 6 right and 12 down of its record (attachTapRig's SHOWN). */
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

function pane(path: () => string) {
	const win = {
		requestAnimationFrame: () => 1, cancelAnimationFrame: noop, setTimeout: () => 0, clearTimeout: noop,
		devicePixelRatio: 1, getComputedStyle: () => ({ fontSize: "16px" }),
	};
	const classList = { add: noop, remove: noop, contains: () => false, toggle: noop };
	const view = {
		dom: { isConnected: true, ownerDocument: { defaultView: win }, parentElement: null },
		scrollDOM: { addEventListener: noop, removeEventListener: noop, classList },
		contentDOM: {},
		state: { field: () => undefined },
	};
	const o = new InkOverlayPlugin(view as never) as unknown as Fields;
	made.push(o);
	const ops: InkOp[] = [];
	Object.assign(o, {
		container: { remove: noop }, scale: 1, cssScale: 1,
		filePath: path,
		camera: { screenToWorld: (x: number, y: number) => ({ x, y }), snapshot: { x: 0, y: 0, zoom: 1 } },
		redrawSelectionUI: noop,
		dispatchInk: (op: InkOp) => { ops.push(op); },
		refreshStrip: noop,
		retirePanSettle: noop,
		indexDirty: true,
		wet: { clear: noop }, highlightWet: { clear: noop }, highlightWetCanvas: { setCssStyles: noop },
		tail: { clearAll: noop, clear: noop, prepareLive: noop }, cssWidth: 800, cssHeight: 600,
	});
	return o;
}

/** What the follow measure did at the rig's start: its answer and the group's correction after it. */
let measured: Record<string, unknown> = {};

/**
 * Twelve strokes in rows of four, 60 apart and 40 down; s5 and s6 one attached group, read from the file. v3: the pane's
 * follow is measured, as attachTapRig does on its own LineAnchors: setList, then measure, with every layout read faked.
 */
async function rig() {
	const path = `row27-l5-${++serial}.md`;
	paths.add(path);
	const pageId = `row27-l5-id-${serial}`;
	const strokes: InkStroke[] = [];
	for (let i = 0; i < 12; i++) strokes.push(stroke(`s${i}`, (i % 4) * 60, Math.floor(i / 4) * 40));
	const doc = "A line of words here.";
	const group: AttachmentRecord = {
		v: 1, id: "g", strokeIds: ["s5", "s6"], target: targetAt(doc, 2, 6, "range"), ref: { x: 0, y: 40 },
		layout: { width: 800, font: 16 }, probe: { id: "s5", x: 60, y: 40 },
	};
	inlineInk.attachHost({
		readPageId: (p) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (): Promise<ParseResult> => {
			const page = emptyPage(pageId);
			page.surface = "inline";
			page.strokes = strokes.map((s) => structuredClone(s));
			page.attachments = [group];
			return { data: page, recovered: false };
		},
		scheduleSidecar() {},
		scheduleSidecarNow: async () => {},
		notify() {},
	});
	await inlineInk.ensureLoaded(path);
	const o = pane(() => path);
	const follow = (o.lineAnchors as Fields).follow as Fields;
	follow.setList(inlineInk.attachments(path));
	const answer = follow.measure({
		inView: () => true,
		refAt: () => ({ x: group.ref.x + SHOWN.dx, y: group.ref.y + SHOWN.dy }),
		blockTop: () => 0,
	});
	measured = { answer, offset: follow.groupOffset("g"), follows: follow.followsText("g"), unread: follow.unread };
	return {
		path, o,
		ids: () => inlineInk.strokes(path).map((s) => s.id),
		members: () => inlineInk.attachments(path).flatMap((a) => (isOpaqueAttachment(a) ? [] : [...a.strokeIds])),
	};
}
type Rig = Awaited<ReturnType<typeof rig>>;

const sample = (x: number, y: number) => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });

/** Where this pane shows each target (noteStrokes: an attached member at its group's place), read before the erase. */
let shownAtErase: Record<string, unknown> = {};

/**
 * One erase gesture (reticle) down the middle of each target where this pane shows it, and its history step as pen-up
 * builds and dispatchInk stamps it.
 */
function erase(r: Rig, targets: readonly string[]): InkOp {
	const o = r.o;
	(o.erasePieces as Set<string>).clear();
	Object.assign(o, { mode: "erase", erased: [], eraseWhole: false, eraseFrom: [...inlineInk.strokes(r.path)], eraseHistoryIdentity: inlineInk.captureHistoryIdentity(r.path) });
	const at = new Map((o.noteStrokes(r.path) as InkStroke[]).map((s) => [s.id, s] as const));
	shownAtErase = Object.fromEntries(targets.map((id) => [id, at.get(id)?.bbox ?? null]));
	shownAtErase.follows = (o.lineAnchors as Fields).follow.followsText("g");
	for (const id of targets) {
		const b = at.get(id)?.bbox;
		if (!b) continue;
		const x = b.x + b.width / 2;
		for (let y = b.y - 2; y <= b.y + b.height + 2; y += 2) o.eraseAt(sample(x, y));
	}
	// InkOverlayPenPath.ts:931-959, the erase branch of pen-up: what survived, at the positions it now occupies.
	const erased = o.erased as Array<{ stroke: InkStroke; index: number }>, eraseFrom = o.eraseFrom as InkStroke[];
	Object.assign(o, { mode: "ink", erased: [], eraseFrom: [], eraseHistoryIdentity: null });
	const inserted: InkStroke[] = [], insertedAt: number[] = [];
	inlineInk.strokes(r.path).forEach((st, i) => {
		if ((o.erasePieces as Set<string>).has(st.id)) { inserted.push(st); insertedAt.push(i); }
	});
	(o.erasePieces as Set<string>).clear();
	const removed = erased.map((e) => e.stroke);
	const removedAt = eraseRemovalIndices(eraseFrom, erased);
	return (o.stampInkIdentity as (op: InkOp) => InkOp)({ type: "replace", path: r.path, removed, removedAt, inserted, insertedAt });
}

/** The page id write's hold, as moveNoteInk (InkOverlayReload.ts:366-372) does it: every stroke but the members moved by dy, and carried. */
function hold(r: Rig, dy: number): string[] {
	const members = new Set(r.members());
	const ids = inlineInk.strokes(r.path).filter((s) => !members.has(s.id)).map((s) => s.id);
	inlineInk.moveStrokes(r.path, ids, 0, dy);
	carryLeftAs(r.path, ids, 0, dy);
	return ids;
}

function piecesOf(r: Rig, id: string): string[] {
	const rec = inlineInk.record(r.path);
	return r.ids().filter((x) => x !== id && cutSource(rec, x) === id);
}

/** Erase `targets`, the hold when `withHold`, then undo; the reads on the way. */
function run(targets: readonly string[], withHold: boolean, label: string) {
	return async () => {
		const r = await rig();
		const step = erase(r, targets);
		const afterErase = { ids: r.ids(), members: r.members(), pieces1: piecesOf(r, "s1"), pieces5: piecesOf(r, "s5") };
		const moved = withHold ? hold(r, DY) : [];
		(r.o.applyInkOp as (op: InkOp) => void)(invertInkOp(step));
		const afterUndo = { ids: r.ids(), pieces1: piecesOf(r, "s1"), pieces5: piecesOf(r, "s5") };
		console.log(`[R27-L5v3 ${label}] ` + JSON.stringify({ measured, shownAtErase, removed: (step as Extract<InkOp, { type: "replace" }>).removed.map((s) => s.id), afterErase, moved, afterUndo }));
		return { r, step, afterErase, moved, afterUndo };
	};
}

const isBox = (b: unknown): boolean => b !== null && typeof b === "object";

describe("row 27 L5 v3: an erase, the page id write's hold, undo, with the group's follow measured", () => {
	it("free ink and an attached member cut, then the hold: undo puts both back", async () => {
		const { afterErase, moved, afterUndo } = await run(["s1", "s5"], true, "free + member, hold")();
		expect([isBox(shownAtErase.s5), shownAtErase.follows], "premise: s5 shown at erase, group follows").toEqual([true, true]);
		expect([afterErase.ids.includes("s1"), afterErase.ids.includes("s5"), afterErase.pieces1.length > 0, afterErase.pieces5.length > 0], "premise: s1 and s5 cut into pieces").toEqual([false, false, true, true]);
		expect([afterErase.members.some((m) => afterErase.pieces5.includes(m)), afterErase.members.some((m) => afterErase.pieces1.includes(m))], "premise: s5's pieces are members, s1's are not").toEqual([true, false]);
		expect([(DY as number) !== 0, afterErase.pieces1.every((p) => moved.includes(p)), afterErase.pieces5.some((p) => moved.includes(p))], "premise: the hold's dy is not 0; it moves s1's pieces and none of s5's").toEqual([true, true, false]);
		expect.soft([afterUndo.ids.includes("s1"), afterUndo.ids.includes("s5")], "undo: s1 and s5 back").toEqual([true, true]);
		expect.soft([afterUndo.pieces1, afterUndo.pieces5], "undo: no piece of either left").toEqual([[], []]);
	});

	it("control, the same cut with no hold: undo puts both back", async () => {
		const { afterErase, afterUndo } = await run(["s1", "s5"], false, "free + member, no hold")();
		expect([isBox(shownAtErase.s5), afterErase.ids.includes("s1"), afterErase.ids.includes("s5"), afterErase.pieces1.length > 0, afterErase.pieces5.length > 0], "premise: s5 shown; s1 and s5 cut").toEqual([true, false, false, true, true]);
		expect([afterUndo.ids.includes("s1"), afterUndo.ids.includes("s5"), afterUndo.pieces1, afterUndo.pieces5]).toEqual([true, true, [], []]);
	});

	it("control, free ink only cut, then the hold: undo puts it back", async () => {
		const { afterErase, moved, afterUndo } = await run(["s1"], true, "free only, hold")();
		expect([afterErase.ids.includes("s1"), afterErase.ids.includes("s5"), afterErase.pieces1.length > 0, afterErase.pieces1.every((p) => moved.includes(p))], "premise: s1 cut and its pieces moved, s5 untouched").toEqual([false, true, true, true]);
		expect([afterUndo.ids.includes("s1"), afterUndo.pieces1]).toEqual([true, []]);
	});

	it("control, a member only cut, then the hold: undo puts it back", async () => {
		const { afterErase, moved, afterUndo } = await run(["s5"], true, "member only, hold")();
		expect([isBox(shownAtErase.s5), afterErase.ids.includes("s1"), afterErase.ids.includes("s5"), afterErase.pieces5.length > 0, afterErase.pieces5.some((p) => moved.includes(p)), moved.length > 0], "premise: s5 shown and cut, its pieces not moved, s1 untouched, the hold moved ink").toEqual([true, true, false, true, false, true]);
		expect([afterUndo.ids.includes("s5"), afterUndo.pieces5]).toEqual([true, []]);
	});
});
