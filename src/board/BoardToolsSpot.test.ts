import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getToolbarCorner, setToolbarCorner } from "../inline/InkOverlay";
import { resetPenToolsForTest, setPenToolsMode } from "../inline/PenToolsMode";
import type { ToolbarCorner } from "../inline/ToolbarCorner";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import type { BoardToolsTarget } from "./BoardController";
import { mountBoardTools } from "./BoardTools";

type Box = { left: number; top: number; right: number; bottom: number };

function place(el: FakeEl, b: Box): void {
	Object.assign(el, { rect: { ...b, width: b.right - b.left, height: b.bottom - b.top } });
}

const boxOf = (el: FakeEl): Box => el.getBoundingClientRect() as unknown as Box;

function drawn(el: FakeEl): Box {
	const at = boxOf(el);
	const m = /translate\((-?\d+(?:\.\d+)?)px, (-?\d+(?:\.\d+)?)px\)/.exec(el.style.transform ?? "");
	const x = m ? Number(m[1]) : 0;
	const y = m ? Number(m[2]) : 0;
	return { left: at.left + x, right: at.right + x, top: at.top + y, bottom: at.bottom + y };
}

const meets = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const target: BoardToolsTarget = {
	live: () => true,
	undo: () => undefined,
	redo: () => undefined,
	canUndo: () => false,
	canRedo: () => false,
	endStroke: () => undefined,
};

let unmounts: Array<() => void> = [];
let cornerBefore: ToolbarCorner;

beforeEach(() => {
	resetPenToolsForTest();
	cornerBefore = getToolbarCorner();
});

afterEach(() => {
	for (const off of unmounts.splice(0)) off();
	resetPenToolsForTest();
	setToolbarCorner(cornerBefore);
});

describe("board toolbar: its default spot and Canvas's own controls", () => {
	it("on an open board the toolbar at its default spot meets none of Canvas's control groups, its top unchanged; a corner the user picked, clear of them, is kept", () => {
		setPenToolsMode("show");
		setToolbarCorner("top-right");
		const content = new FakeEl("div", new FakeDoc(), { cls: "view-content" });
		const controls = content.createDiv({ cls: "canvas-wrapper" }).createDiv({ cls: "canvas-controls" });
		const groups = [controls.createDiv({ cls: "canvas-control-group" }), controls.createDiv({ cls: "canvas-control-group" })];
		unmounts.push(mountBoardTools(content as unknown as HTMLElement, target, () => {}, () => {}));
		const root = content.querySelector(".handwriting-board-tools");
		const strip = content.querySelector(".handwriting-mobile-tools");
		const pill = content.querySelector(".handwriting-pen-pill");
		if (!root || !strip || !pill) throw new Error("premise: the board's toolbar is up");
		place(root, { left: 0, top: 0, right: 1600, bottom: 900 });
		place(strip, { left: 1172, top: 8, right: 1592, bottom: 56 });
		place(pill, { left: 1550, top: 8, right: 1592, bottom: 42 });
		place(controls, { left: 1548, top: 8, right: 1592, bottom: 180 });
		place(groups[0]!, { left: 1548, top: 8, right: 1592, bottom: 52 });
		place(groups[1]!, { left: 1548, top: 60, right: 1592, bottom: 180 });
		place(strip, { left: 8, top: 8, right: 428, bottom: 56 });
		place(pill, { left: 8, top: 8, right: 50, bottom: 42 });
		setToolbarCorner("top-left");
		expect(strip.style.transform ?? "", "a corner the user picked was moved").toBe("");
		place(strip, { left: 1172, top: 8, right: 1592, bottom: 56 });
		place(pill, { left: 1550, top: 8, right: 1592, bottom: 42 });
		setToolbarCorner("top-right");
		for (const [i, group] of groups.entries()) {
			expect(meets(drawn(strip), boxOf(group)), `the toolbar covers Canvas's control group ${i + 1}`).toBe(false);
		}
		expect(drawn(strip).top, "the toolbar's top moved").toBe(8);
		expect(drawn(strip).right, "the toolbar's gap from the controls column").toBe(1540);
	});
});

function boardPane(width: number, height: number): { strip: FakeEl; groups: FakeEl[] } {
	setPenToolsMode("show");
	setToolbarCorner("top-right");
	const content = new FakeEl("div", new FakeDoc(), { cls: "view-content" });
	const controls = content.createDiv({ cls: "canvas-wrapper" }).createDiv({ cls: "canvas-controls" });
	const groups = [controls.createDiv({ cls: "canvas-control-group" }), controls.createDiv({ cls: "canvas-control-group" })];
	unmounts.push(mountBoardTools(content as unknown as HTMLElement, target, () => {}, () => {}));
	const root = content.querySelector(".handwriting-board-tools");
	const strip = content.querySelector(".handwriting-mobile-tools");
	const pill = content.querySelector(".handwriting-pen-pill");
	if (!root || !strip || !pill) throw new Error("premise: the board's toolbar is up");
	const r = width;
	place(root, { left: 0, top: 0, right: r, bottom: height });
	place(strip, { left: r - 428, top: 8, right: r - 8, bottom: 56 });
	place(pill, { left: r - 50, top: 8, right: r - 8, bottom: 42 });
	place(controls, { left: r - 52, top: 8, right: r - 8, bottom: 180 });
	place(groups[0]!, { left: r - 52, top: 8, right: r - 8, bottom: 52 });
	place(groups[1]!, { left: r - 52, top: 60, right: r - 8, bottom: 180 });
	setToolbarCorner("top-left");
	setToolbarCorner("top-right");
	return { strip, groups };
}

describe("board toolbar: Canvas's own controls on a narrow board pane", () => {
	it("a pane too narrow for the toolbar beside the controls: it goes below the whole column, its right edge kept, inside the pane and on no control group", () => {
		const { strip, groups } = boardPane(450, 900);
		const at = drawn(strip);
		expect(at.left, `the toolbar's left edge left the pane: ${JSON.stringify(at)}`).toBeGreaterThanOrEqual(0);
		expect(at.right, "the toolbar's right edge").toBe(442);
		for (const [i, group] of groups.entries()) {
			expect(meets(at, boxOf(group)), `the toolbar covers Canvas's control group ${i + 1}`).toBe(false);
		}
		expect(at.top, "the toolbar's top: 8 px under the whole column, not between its groups").toBe(188);
	});

	it("a pane too small for the toolbar beside or below the controls: it stays inside the pane at its own right edge", () => {
		const { strip } = boardPane(450, 220);
		const at = drawn(strip);
		expect(at.left, `the toolbar's left edge left the pane: ${JSON.stringify(at)}`).toBeGreaterThanOrEqual(0);
		expect(at.bottom, `the toolbar's bottom edge left the pane: ${JSON.stringify(at)}`).toBeLessThanOrEqual(220);
		expect([at.top, at.right], "the toolbar's own spot").toEqual([8, 442]);
	});
});
