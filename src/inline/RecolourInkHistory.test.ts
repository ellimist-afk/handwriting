/**
 * A colour step in the editor history is an ink step, including one an earlier load of the plugin wrote (known by its
 * shape): its undo keeps the scroll and the caret, never jumps to where the caret was when the colour was set.
 */
import { describe, expect, it, vi } from "vitest";
import { EditorState, StateEffect, Transaction, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { history, invertedEffects, isolateHistory, undo } from "@codemirror/commands";
import { inkHistorySupport } from "./InkHistory";

vi.mock("../diag/UndoHistoryTrace", () => ({
	recordUndoObservation: () => {},
	queueUndoPostObservation: () => {},
	undoTraceIdentityForView: () => ({}),
}));

/** An effect type from an earlier load of the plugin: not `inkEffect`, but carrying an ink op's shape. */
const legacy = StateEffect.define<unknown>();

function editor() {
	let snapshots = 0;
	const snapshot = StateEffect.define<number>();
	const view = {
		state: EditorState.create({
			doc: "hello",
			extensions: [history(), inkHistorySupport(), invertedEffects.of((tr) => tr.effects.filter((e) => e.is(legacy)).map((e) => legacy.of(e.value)))],
		}),
		scrollDOM: { scrollLeft: 7, scrollTop: 9 },
		scrollSnapshot: () => snapshot.of(++snapshots),
		dispatch(spec: TransactionSpec | Transaction) {
			const tr = spec instanceof Transaction ? spec : this.state.update(spec);
			const startState = this.state;
			this.state = tr.state;
			const update = { view: this, startState, state: this.state, transactions: [tr] } as unknown as ViewUpdate;
			for (const listener of this.state.facet(EditorView.updateListener)) listener(update);
		},
	};
	const run = () => undo({ state: view.state, dispatch: (tr) => view.dispatch(tr) });
	return { view, run, snapshots: () => snapshots };
}

const colourStep = () => ({ type: "recolour", path: "n.md", strokeIds: ["s1", "s2"], before: ["#000000", "#1971c2"], after: ["#e03131", "#e03131"] });

describe("a colour step an earlier load of the plugin wrote", () => {
	it("is known by its shape: its undo keeps the scroll and the caret", () => {
		const h = editor();
		h.view.dispatch({ effects: legacy.of(colourStep()), annotations: [isolateHistory.of("full")] });
		expect(h.run()).toBe(true);
		expect(h.snapshots()).toBe(1);
	});
	it("one missing its colour lists is not (control)", () => {
		const h = editor();
		h.view.dispatch({ effects: legacy.of({ ...colourStep(), after: undefined }), annotations: [isolateHistory.of("full")] });
		expect(h.run()).toBe(true);
		expect(h.snapshots()).toBe(0);
	});
});
