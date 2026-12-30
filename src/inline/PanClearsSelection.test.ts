import { beforeEach, describe, expect, it, vi } from "vitest";

import {
	InkOverlayPlugin,
	addStripSurface,
	getInlinePanMode,
	releaseTipModes,
	setInlineLassoMode,
	setInlinePanMode,
} from "./InkOverlay";
import { SelectionModel } from "../objects/SelectionModel";
import { tipMode } from "./TipMode";

function makeNoteRig() {
	const view = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	const refresh = vi.fn();
	const selection = new SelectionModel();
	selection.selectExactly(["s1"]);
	view.selection = selection;
	view.mobileTools = { refresh };
	view.redrawSelectionUI = () => undefined;

	const proto = InkOverlayPlugin.prototype as unknown as {
		dissolveSelection(this: unknown): void;
	};
	return {
		selection,
		refresh,
		dissolve: () => proto.dissolveSelection.call(view),
	};
}

describe("entering pan mode and the live selection", () => {
	beforeEach(() => releaseTipModes());

	it("the note surface's dissolve leaves the strip agreeing with the selection", () => {
		const rig = makeNoteRig();
		expect(rig.selection.isEmpty).toBe(false);
		expect(rig.refresh).not.toHaveBeenCalled();

		rig.dissolve();

		expect(rig.selection.isEmpty).toBe(true);
		expect(rig.refresh).toHaveBeenCalledTimes(1);
	});

	it("dissolving nothing does not churn the strip", () => {
		const rig = makeNoteRig();
		rig.selection.clear();
		expect(rig.selection.isEmpty).toBe(true);

		rig.dissolve();

		expect(rig.refresh).not.toHaveBeenCalled();
	});

	it("entering pan from lasso notifies every REGISTERED tip-mode listener", () => {
		const onTipMode = vi.fn();
		const undo = addStripSurface(() => undefined, onTipMode);
		try {
			setInlineLassoMode(true);
			expect(tipMode()).toBe("lasso");
			onTipMode.mockClear();

			setInlinePanMode(true);

			expect(getInlinePanMode()).toBe(true);
			expect(onTipMode).toHaveBeenCalledTimes(1);
		} finally {
			undo();
		}
	});

	it("pan to pan does not dissolve again", () => {
		const onTipMode = vi.fn();
		const undo = addStripSurface(() => undefined, onTipMode);
		try {
			setInlinePanMode(true);
			expect(tipMode()).toBe("pan");
			onTipMode.mockClear();

			setInlinePanMode(true);

			expect(tipMode()).toBe("pan");
			expect(onTipMode).not.toHaveBeenCalled();
		} finally {
			undo();
		}
	});
});
