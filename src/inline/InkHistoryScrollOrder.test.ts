/**
 * The overlay's scroll handler sees every scroll request before the undo reveal's, in any install order.
 */
import { describe, expect, it } from "vitest";
import { EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { inkHistorySupport } from "./InkHistory";
import { consumeViewportScroll, viewportScrollLifetime } from "./InkOverlay";

describe("scroll handler order with undo support", () => {
	it("the overlay's handler is first when it is installed again after undo support", () => {
		const state = EditorState.create({ extensions: [inkHistorySupport()] });
		const again = state.update({ effects: StateEffect.appendConfig.of(viewportScrollLifetime({} as EditorView).extension) }).state;
		const handlers = again.facet(EditorView.scrollHandler);
		expect(handlers).toHaveLength(2);
		expect(handlers[0]).toBe(consumeViewportScroll);
	});
});
