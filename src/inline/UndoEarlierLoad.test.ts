import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { Compartment, EditorState, StateEffect, type StateCommand, type Transaction } from "@codemirror/state";
import { history, invertedEffects, isolateHistory, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { inlineInk } from "./InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport, invertInkOp, type InkOp } from "./InkHistory";
import { openMixRig, type MixRig } from "./overlayRig.testutil";
import { serializePage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { sha256 } from "../pdf/Sha256";

declare const process: { env: Record<string, string | undefined> };

function stroke(n: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: 100 + i * 20, y: 200 + n * 40 + (i % 2) * 6, pressure: 0.5, t: i * 8 }));
	return { id: `s${n}`, tool: "pen", color: "#123456", width: 2, points, bbox: computeBBox(points, 2), createdAt: n };
}

const TEN = Array.from({ length: 10 }, (_, i) => `s${i + 1}`);
const ids = (rig: MixRig): string[] => inlineInk.strokes(rig.path).map((s) => s.id);

function savedFile(rig: MixRig, cell: string): string {
	const page = rig.saved[rig.saved.length - 1];
	if (!page) throw new Error(`${cell}: nothing saved`);
	const bytes = serializePage(page);
	const dir = process.env.HW_UNDO_BYTES_DIR;
	if (dir) writeFileSync(`${dir}/${cell}.json`, bytes);
	// eslint-disable-next-line no-console
	const hex = Array.from(sha256(new TextEncoder().encode(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
	console.log(`UNDO-BYTES ${cell} | ${bytes.length} bytes | sha256 ${hex}`);
	return bytes;
}

async function editorOverEarlierLoad(earlier: "older build" | "this build" = "older build") {
	const rig = await openMixRig(TEN.map((_, i) => stroke(i + 1)));
	const call = (name: string, ...a: unknown[]): unknown => (rig.overlay[name] as (...x: unknown[]) => unknown).apply(rig.overlay, a);
	const older = StateEffect.define<InkOp>();
	const load = new Compartment();
	const olderFacet = invertedEffects.of((tr) => tr.effects.filter((e) => e.is(older)).map((e) => older.of(invertInkOp((e as StateEffect<InkOp>).value))));
	let earlierLoaded = true;
	let state = EditorState.create({ doc: "a note with ink", extensions: [history(), load.of(olderFacet)] });
	const dispatch = (tr: Transaction): void => {
		state = tr.state;
		if (earlierLoaded) {
			if (!(tr.isUserEvent("undo") || tr.isUserEvent("redo"))) return;
			for (const e of tr.effects) {
				if (!e.is(older)) continue;
				const op = e.value;
				if (earlier === "this build") call("applyInkOp", { ...op, historyIdentity: undefined });
				else if (op.type === "remove") inlineInk.applyRemove(op.path, op.strokes.map((s) => s.id));
				else if (op.type === "add") inlineInk.applyAdd(op.path, op.strokes);
			}
			return;
		}
		if (tr.annotation(inkApplied)) return;
		const ops = tr.effects.filter((e) => e.is(inkEffect)).map((e) => e.value);
		if (ops.length > 1) {
			call("endLiveGestureForHistory");
			if (!ops.every((op) => call("inkOpStands", op, tr.docChanged))) return;
		}
		for (const op of ops) call("applyInkOp", op, tr.docChanged);
	};
	const run = (cmd: StateCommand): boolean => cmd({ state, dispatch });
	const token = Symbol("an earlier load's record");
	const pageId = inlineInk.pageIdOf(rig.path) ?? undefined;
	const held = (id: string): InkStroke => {
		const s = inlineInk.strokes(rig.path).find((x) => x.id === id);
		if (!s) throw new Error(`no stroke ${id}`);
		return s;
	};
	return {
		rig,
		undo: () => run(undo),
		redo: () => run(redo),
		undoLit: () => undoDepth(state) > 0,
		redoLit: () => redoDepth(state) > 0,
		olderStep(id: string) {
			dispatch(state.update({ effects: older.of({ type: "add", path: rig.path, historyIdentity: token, pageId, strokes: [held(id)] }), annotations: isolateHistory.of("full") }));
		},
		ownStep(id: string) {
			dispatch(state.update({ effects: inkEffect.of({ type: "add", path: rig.path, pageId, strokes: [held(id)] }), annotations: [inkApplied.of(true), isolateHistory.of("full")] }));
		},
		reload() {
			earlierLoaded = false;
			dispatch(state.update({ effects: load.reconfigure(inkHistorySupport()) }));
		},
	};
}

describe("Undo and Redo on ink steps an earlier load of the plugin wrote", () => {
	it("Undo on steps an earlier load wrote: each press while Undo is lit takes that step's stroke, and Undo goes dim with the last", async () => {
		const e = await editorOverEarlierLoad();
		const older = ["s5", "s6", "s7", "s8", "s9", "s10"];
		for (const id of older) e.olderStep(id);
		e.reload();
		expect(ids(e.rig), "premise: the reload changed no ink").toEqual(TEN);
		for (const id of [...older].reverse()) {
			expect(e.undoLit(), `premise: Undo lit before the press for ${id}`).toBe(true);
			e.undo();
			expect(ids(e.rig), `the press took ${id}`).not.toContain(id);
		}
		expect(ids(e.rig), "the earlier load's six strokes gone, the rest kept").toEqual(["s1", "s2", "s3", "s4"]);
		expect(e.undoLit(), "Undo dim with nothing left to undo").toBe(false);
	});

	it("Redo on steps an earlier load undid: each press while Redo is lit puts that step's stroke back, and Redo goes dim with the last", async () => {
		const e = await editorOverEarlierLoad("this build");
		for (const id of ["s8", "s9", "s10"]) e.olderStep(id);
		e.undo();
		e.undo();
		expect(ids(e.rig), "premise: the earlier load's own undo took s10 and s9").toEqual(TEN.slice(0, 8));
		e.reload();
		for (const id of ["s9", "s10"]) {
			expect(e.redoLit(), `premise: Redo lit before the press for ${id}`).toBe(true);
			e.redo();
			expect(ids(e.rig), `the press put ${id} back`).toContain(id);
		}
		expect(ids(e.rig), "all ten, in their order").toEqual(TEN);
		expect(e.redoLit(), "Redo dim with nothing left to redo").toBe(false);
	});

	it("Redo on steps an older build undid, which kept no record of what its Undo took: the Redo puts back nothing", async () => {
		const e = await editorOverEarlierLoad("older build");
		for (const id of ["s8", "s9", "s10"]) e.olderStep(id);
		inlineInk.applyRemove(e.rig.path, ["s10"]);
		e.undo();
		e.undo();
		expect(ids(e.rig), "premise: s9 and s10 are gone").toEqual(TEN.slice(0, 8));
		e.reload();
		e.redo();
		e.redo();
		expect(ids(e.rig), "neither Redo put a stroke back: this load cannot tell which the Undo took").toEqual(TEN.slice(0, 8));
	});

	it("an earlier load's steps undone and redone by this load: the saved file is byte for byte the file before", async () => {
		const e = await editorOverEarlierLoad();
		inlineInk.save(e.rig.path);
		const before = savedFile(e.rig, "earlier-before");
		const older = ["s7", "s8", "s9", "s10"];
		for (const id of older) e.olderStep(id);
		e.reload();
		for (let i = 0; i < older.length; i++) e.undo();
		expect(ids(e.rig), "premise: the four undos took the four").toEqual(TEN.slice(0, 6));
		for (let i = 0; i < older.length; i++) e.redo();
		expect(ids(e.rig), "premise: the four redos put the four back").toEqual(TEN);
		inlineInk.save(e.rig.path);
		expect(savedFile(e.rig, "earlier-after"), "the saved file after the undos and redos").toBe(before);
	});

	it("this load's own steps undone and redone: the saved file is byte for byte the file before", async () => {
		const e = await editorOverEarlierLoad();
		e.reload();
		inlineInk.save(e.rig.path);
		const before = savedFile(e.rig, "own-before");
		const own = ["s7", "s8", "s9", "s10"];
		for (const id of own) e.ownStep(id);
		for (let i = 0; i < own.length; i++) e.undo();
		expect(ids(e.rig), "premise: the four undos took the four").toEqual(TEN.slice(0, 6));
		for (let i = 0; i < own.length; i++) e.redo();
		expect(ids(e.rig), "premise: the four redos put the four back").toEqual(TEN);
		inlineInk.save(e.rig.path);
		expect(savedFile(e.rig, "own-after"), "the saved file after the undos and redos").toBe(before);
	});
});
