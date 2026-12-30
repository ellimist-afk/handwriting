import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { history, redo, undo } from "@codemirror/commands";
import { strokeFrom } from "../ink/ScribbleErase.fixture";
import type { InkStroke } from "../ink/Stroke";
import { InkOverlayPlugin } from "../inline/InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport, invertInkOp, type InkOp } from "../inline/InkHistory";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { SelectionModel } from "../objects/SelectionModel";
import {
	applyBlockInkOp, beginBlockRead, binBlock, binBlockEnded, bindBlockPermission, blockEraseOp, blockReadRefusedNow,
	changeBlockStrokes, finishBlockRead, liveBlockPage, setBlockSaves,
} from "./BlockInkSession";

const ROW = 24;
const CAP = 1000;
const BLOCK = "11111111-2222-3333-4444-555555555555.block1";

const across = (id: string, x0: number, x1: number): InkStroke => strokeFrom(id, [{ x: x0, y: 20 }, { x: x1, y: 30 }]);
const reread = (page: PageData): PageData => parsePage(serializePage(page), BLOCK).data;
const names = (page: PageData | null | undefined): string[] | undefined => page?.strokes.map((s) => s.id);

function emptyBlock(): PageData {
	const page = emptyPage(BLOCK);
	page.surface = "block";
	page.blockBox = { width: 600, height: 3 * ROW };
	return reread(page);
}

let saved: PageData | null = null;
function ids(): string[] {
	const shown = names(liveBlockPage(BLOCK)) ?? [];
	expect(names(saved), "the save holds what the block shows").toEqual(shown);
	return shown;
}

function add(...strokes: InkStroke[]): InkOp {
	expect(changeBlockStrokes(BLOCK, (list) => [...list, ...strokes], emptyBlock(), ROW, CAP), "premise: the strokes are saved").not.toBeNull();
	return { type: "add", path: BLOCK, pageId: BLOCK, strokes };
}

function lassoDelete(...gone: string[]): InkOp {
	const before = liveBlockPage(BLOCK)!.strokes.slice();
	const strokes = before.filter((s) => gone.includes(s.id));
	expect(strokes.map((s) => s.id), "premise: the strokes to delete are there").toEqual(gone);
	changeBlockStrokes(BLOCK, (list) => list.filter((s) => !gone.includes(s.id)));
	return { type: "remove", path: BLOCK, pageId: BLOCK, strokes, indices: strokes.map((s) => before.indexOf(s)) };
}

function erase(gone: string, ...pieces: InkStroke[]): InkOp {
	const before = liveBlockPage(BLOCK)!.strokes.slice();
	const after = changeBlockStrokes(BLOCK, (list) => list.flatMap((s) => (s.id === gone ? pieces : [s])));
	return blockEraseOp(BLOCK, before, after!.strokes)!;
}

const READER = { removal: 0, current: () => true, closed: false };

function otherDeviceErased(...gone: string[]): void {
	const now = liveBlockPage(BLOCK)!;
	const read = beginBlockRead(BLOCK, undefined, 0);
	saved = reread({ ...now, strokes: now.strokes.filter((s) => !gone.includes(s.id)) });
	finishBlockRead(BLOCK, read, saved, undefined, READER);
}

const pressUndo = (step: InkOp): boolean => applyBlockInkOp(invertInkOp(step));
const pressRedo = (step: InkOp): boolean => applyBlockInkOp(step);

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	saved = null;
	setBlockSaves({ schedule: (_id, data) => void (saved = data) });
	bindBlockPermission(() => true);
});
afterEach(() => {
	setBlockSaves(null);
	vi.unstubAllGlobals();
});

describe("a stroke somebody else erased stays erased through Undo and Redo", () => {
	it("erased whole in the other pane", () => {
		const draw = add(across("S", 50, 300));
		erase("S");
		expect(ids(), "premise: the other pane erased S").toEqual([]);
		expect(pressUndo(draw)).toBe(true);
		expect(ids(), "premise: Undo found nothing to take").toEqual([]);
		expect(pressRedo(draw), "the key stops at the block's step").toBe(true);
		expect(ids(), "Redo brought back the stroke the other pane erased").toEqual([]);
	});

	it("erased in part in the other pane: the whole stroke is not drawn over its pieces", () => {
		const draw = add(across("S", 50, 300));
		erase("S", across("S-a", 50, 140), across("S-b", 210, 300));
		expect(ids(), "premise: the other pane cut S in two").toEqual(["S-a", "S-b"]);
		expect(pressUndo(draw)).toBe(true);
		expect(ids(), "premise: Undo found nothing to take").toEqual(["S-a", "S-b"]);
		expect(pressRedo(draw)).toBe(true);
		expect(ids(), "the whole stroke and its pieces are both drawn").toEqual(["S-a", "S-b"]);
	});

	it("undone and redone before the other pane erased it", () => {
		const draw = add(across("S", 50, 300));
		pressUndo(draw);
		pressRedo(draw);
		expect(ids(), "premise: Redo put S back").toEqual(["S"]);
		erase("S");
		pressUndo(draw);
		expect(ids(), "premise: Undo found nothing to take").toEqual([]);
		pressRedo(draw);
		expect(ids(), "Redo brought back the stroke the other pane erased").toEqual([]);
	});

	it("a paste of two strokes the other device deleted", () => {
		const paste = add(across("P1", 50, 150), across("P2", 200, 300));
		otherDeviceErased("P1", "P2");
		expect(ids(), "premise: the read took both").toEqual([]);
		expect(pressUndo(paste)).toBe(true);
		expect(ids(), "premise: Undo found nothing to take").toEqual([]);
		expect(pressRedo(paste)).toBe(true);
		expect(ids(), "Redo brought back the strokes the other device deleted").toEqual([]);
	});

	it("control: one stroke the other device deleted", () => {
		const draw = add(across("S", 50, 300));
		otherDeviceErased("S");
		expect(ids(), "premise: the read took S").toEqual([]);
		pressUndo(draw);
		pressRedo(draw);
		expect(ids()).toEqual([]);
	});

	it("deleted in the other pane, each pane with its own history: only the other pane's own Undo brings it back, once", () => {
		const a = pane(), b = pane();
		a.record(add(across("S", 50, 300)));
		b.record(lassoDelete("S"));
		expect(ids(), "premise: pane B deleted S").toEqual([]);
		expect(a.run(undo)).toBe(true);
		expect(ids(), "premise: pane A's Undo found nothing to take").toEqual([]);
		expect(a.run(redo)).toBe(true);
		expect(ids(), "pane A's Redo brought back the stroke pane B deleted").toEqual([]);
		expect(b.run(undo)).toBe(true);
		expect(ids(), "pane B's own Undo").toEqual(["S"]);
		a.run(undo);
		expect(ids(), "S is there again, so pane A's Undo takes it").toEqual([]);
		a.run(redo);
		expect(ids(), "and pane A's Redo puts that back").toEqual(["S"]);
	});
});

const STOPS: Array<{ name: string; shut: () => void; open: (...gone: string[]) => void }> = [
	{
		name: "its file cannot be read",
		shut: () => {
			finishBlockRead(BLOCK, beginBlockRead(BLOCK, undefined, 0), null, undefined, READER);
			expect(blockReadRefusedNow(BLOCK), "premise: the block is refused").toBe(true);
		},
		open: (...gone) => {
			otherDeviceErased(...gone);
			expect(blockReadRefusedNow(BLOCK), "premise: the block is read again").toBe(false);
		},
	},
	{
		name: "its bin's Remove is out, and then the block stays",
		shut: () => binBlock(BLOCK),
		open: (...gone) => {
			binBlockEnded(BLOCK, false);
			for (const id of gone) erase(id);
		},
	},
	{
		name: "its note may not write in it for now",
		shut: () => void bindBlockPermission(() => false),
		open: (...gone) => {
			bindBlockPermission(() => true);
			for (const id of gone) erase(id);
		},
	},
];

describe("a key pressed while the block takes no step", () => {
	it.each(STOPS)("Undo while $name, the strokes erased by others after it: Redo puts nothing back", ({ shut, open }) => {
		const paste = add(across("P1", 50, 150), across("P2", 200, 300));
		shut();
		pressUndo(paste);
		expect(ids(), "premise: Undo changed nothing").toEqual(["P1", "P2"]);
		open("P1", "P2");
		expect(ids(), "premise: others erased both").toEqual([]);
		pressRedo(paste);
		expect(ids(), "Redo brought back strokes others erased").toEqual([]);
	});

	it("Undo while an older read of the block is still out: Redo puts nothing back once every read is in", () => {
		const paste = add(across("P1", 50, 150), across("P2", 200, 300));
		const older = beginBlockRead(BLOCK, undefined, 0);
		otherDeviceErased("P1", "P2");
		expect(ids(), "premise: the newer read took both").toEqual([]);
		pressUndo(paste);
		finishBlockRead(BLOCK, older, undefined, undefined, READER);
		expect(ids(), "premise: Undo changed nothing").toEqual([]);
		pressRedo(paste);
		expect(ids(), "Redo brought back the strokes the other device deleted").toEqual([]);
	});

	it.each(STOPS)("control: Undo takes the stroke, Redo is pressed while $name: the next Undo and Redo put it back", ({ shut, open }) => {
		const draw = add(across("K", 50, 100));
		const last = add(across("S", 150, 300));
		pressUndo(last);
		expect(ids(), "premise: Undo took S").toEqual(["K"]);
		shut();
		pressRedo(last);
		expect(ids(), "premise: Redo changed nothing").toEqual(["K"]);
		open();
		pressUndo(last);
		expect(ids(), "premise: nothing left for this Undo").toEqual(["K"]);
		pressRedo(last);
		expect(ids(), "the stroke the user's own Undo took is back").toEqual(["K", "S"]);
		pressUndo(last);
		pressUndo(draw);
		expect(ids()).toEqual([]);
	});

	it.each(STOPS)("control: a lasso Delete, its Undo pressed while $name: the next Redo and Undo bring all of it back", ({ shut, open }) => {
		add(across("K", 50, 100), across("D1", 150, 200), across("D2", 250, 300));
		const drop = lassoDelete("K", "D1");
		shut();
		pressUndo(drop);
		expect(ids(), "premise: Undo changed nothing").toEqual(["D2"]);
		open();
		pressRedo(drop);
		expect(ids(), "premise: nothing left to delete").toEqual(["D2"]);
		pressUndo(drop);
		expect(ids(), "the deleted strokes are back in their places").toEqual(["K", "D1", "D2"]);
	});
});

describe("controls: what the user's own hand or key took out comes back", () => {
	it("a drawn stroke, undone and redone twice, is the same stroke once", () => {
		const s = across("S", 50, 300);
		const draw = add(s);
		for (let i = 0; i < 2; i++) {
			pressUndo(draw);
			expect(ids()).toEqual([]);
			pressRedo(draw);
			expect(ids()).toEqual(["S"]);
		}
		expect(liveBlockPage(BLOCK)!.strokes).toEqual([s]);
	});

	it("a lasso Delete, undone, redone and undone again", () => {
		add(across("K", 50, 100), across("D1", 150, 200), across("D2", 250, 300));
		const drop = lassoDelete("K", "D1");
		pressUndo(drop);
		expect(ids()).toEqual(["K", "D1", "D2"]);
		pressRedo(drop);
		expect(ids()).toEqual(["D2"]);
		pressUndo(drop);
		expect(ids()).toEqual(["K", "D1", "D2"]);
	});

	it("a whole and a part erase, each undone, redone and undone again", () => {
		add(across("W", 50, 100), across("S", 150, 400));
		const whole = erase("W");
		const part = erase("S", across("S-a", 150, 200));
		for (let i = 0; i < 2; i++) {
			expect(ids()).toEqual(["S-a"]);
			pressUndo(part);
			expect(ids()).toEqual(["S"]);
			pressUndo(whole);
			expect(ids()).toEqual(["W", "S"]);
			pressRedo(whole);
			pressRedo(part);
		}
		expect(ids()).toEqual(["S-a"]);
	});
});

describe("the plugin loads again between the Undo and the Redo", () => {
	async function load() {
		vi.resetModules();
		const session = await import("./BlockInkSession");
		session.setBlockSaves({ schedule: (_id, data) => void (saved = data) });
		session.bindBlockPermission(() => true);
		return session;
	}
	beforeAll(async () => {
		vi.stubGlobal("window", globalThis);
		(await load()).setBlockSaves(null);
		vi.unstubAllGlobals();
	}, 120_000);

	async function undoneThenLoaded(erased: boolean) {
		const first = await load();
		const strokes = [across("S", 50, 300)];
		const draw: InkOp = { type: "add", path: BLOCK, pageId: BLOCK, strokes };
		first.changeBlockStrokes(BLOCK, () => strokes, emptyBlock(), ROW, CAP);
		if (erased) first.changeBlockStrokes(BLOCK, () => []);
		expect(names(saved), "premise: S as the Undo finds it").toEqual(erased ? [] : ["S"]);
		first.applyBlockInkOp(invertInkOp(draw));
		expect(names(saved), "premise: S is out").toEqual([]);
		first.setBlockSaves(null);
		const second = await load();
		expect(second.applyBlockInkOp, "premise: another run of the block code").not.toBe(first.applyBlockInkOp);
		second.changeBlockStrokes(BLOCK, (list) => [...list, across("T", 350, 400)], reread(saved!), ROW, CAP);
		expect(names(saved), "premise: the new load writes in the block").toEqual(["T"]);
		second.applyBlockInkOp({ ...draw });
		second.setBlockSaves(null);
		return names(saved);
	}

	it("Redo does not bring back a stroke the other pane erased before the Undo", async () => {
		expect(await undoneThenLoaded(true)).toEqual(["T"]);
	});

	it("control: Redo puts back the stroke the Undo took", async () => {
		expect(await undoneThenLoaded(false)).toEqual(["T", "S"]);
	});
});

function pane() {
	let state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport()] });
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const overlay = Object.create(InkOverlayPlugin.prototype) as any;
	Object.assign(overlay, {
		filePath: () => "note.md", selection: new SelectionModel(),
		scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {},
	});
	const dispatch = (input: Transaction | TransactionSpec) => {
		const tr = input instanceof Transaction ? input : state.update(input);
		state = tr.state;
		for (const e of tr.effects) if (e.is(inkEffect) && !tr.annotation(inkApplied)) overlay.applyInkOp(e.value);
	};
	overlay.view = { get state() { return state; }, dispatch };
	return {
		run: (c: StateCommand) => c({ state, dispatch }),
		record: (op: InkOp) => overlay.dispatchInk(op),
	};
}
