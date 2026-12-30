import { describe, expect, it, vi } from "vitest";
import { focusClaimedPenEditor } from "./InlineFocus";

describe("inline pen focus", () => {
	it("focuses the editor after a claimed pen contact cancelled native focus", () => {
		const focus = vi.fn();
		focusClaimedPenEditor({ hasFocus: false, focus });
		expect(focus).toHaveBeenCalledOnce();
	});

	it("does not refocus an editor that already owns the keyboard", () => {
		const focus = vi.fn();
		focusClaimedPenEditor({ hasFocus: true, focus });
		expect(focus).not.toHaveBeenCalled();
	});

	it("does not focus at all when suppressed, however unfocused the view", () => {
		let focused = 0;
		const view = { hasFocus: false, focus: () => void focused++ };
		focusClaimedPenEditor(view, true);
		focusClaimedPenEditor(view, true);
		expect(focused).toBe(0);
	});

	const editor = (told: [number, number], now: [number, number]) => {
		const scrollDOM = { scrollLeft: now[0], scrollTop: now[1] };
		return { hasFocus: false, scrollDOM, focus: () => { if (!scrollDOM.scrollTop && (told[0] || told[1])) [scrollDOM.scrollLeft, scrollDOM.scrollTop] = told; } };
	};
	it.each<[string, [number, number], [number, number]]>([
		["at the note's top, the editor told of a scroll further down", [0, 200], [0, 0]],
		["at the note's top and moved across, the editor told of another place across", [900, 0], [300, 0]],
		["where the person has scrolled to since", [0, 200], [40, 900]],
	])("leaves the page where it stands: %s", (_, told, now) => {
		const view = editor(told, now);
		focusClaimedPenEditor(view);
		expect([view.scrollDOM.scrollLeft, view.scrollDOM.scrollTop]).toEqual(now);
	});
});
