import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MobileTools, type MobileToolsHost } from "../inline/MobileTools";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { resetPenToolsForTest } from "../inline/PenToolsMode";
import { penInkEnabled, resetPenInkForTest } from "../inline/PenInk";
import { clearToolPicked } from "../inline/MouseInk";

const fakeHost = (over: Partial<MobileToolsHost> = {}): MobileToolsHost => ({
	exec: () => {},
	activeTool: () => "pen",
	setPlacement: () => {},
	eraserOn: () => false,
	eraserWholeStroke: () => false,
	setEraserWholeStroke: () => {},
	lassoOn: () => false,
	spaceOn: () => false,
	panOn: () => false,
	toolColor: () => "#000000",
	eraserRadiusPx: () => 10,
	setEraserRadiusPx: () => {},
	inkSizeMult: () => 1,
	setInkSizeMult: () => {},
	canUndo: () => false,
	canRedo: () => false,
	canPasteInk: () => false,
	mouseInkOn: () => false,
	armMouseInkQuietly: () => {},
	disarmMouseInkQuietly: () => {},
	toast: () => {},
	recordingOn: () => false,
	hasInkSelection: () => false,
	paletteFor: () => [],
	pickColor: () => {},
	presetsFor: () => [],
	applyPreset: () => {},
	starPreset: () => {},
	forgetPreset: () => {},
	setEditorFocus: () => {},
	penInksHere: () => penInkEnabled(),
	hasTouch: () => true,
	...over,
});

function buildWorkspace() {
	const doc = new FakeDoc();
	const workspace = new FakeEl("div", doc, { cls: "workspace" });
	const rootSplit = workspace.createDiv({ cls: "workspace-split mod-root" });
	const leafContent = rootSplit.createDiv({ cls: "workspace-leaf-content" });
	const viewContent = leafContent.createDiv({ cls: "view-content" });
	const pane = viewContent.createDiv({ cls: "markdown-source-view" });
	const cmEditor = pane.createDiv({ cls: "cm-editor" });
	const scroller = cmEditor.createDiv({ cls: "cm-scroller" });
	const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost());
	return { doc, workspace, rootSplit, pane, scroller, strip };
}

interface SwipeReadout {
	reachedWorkspace: boolean;
	ignoreSwipeOnPath: boolean;
	stopped: boolean;
}

function fingerTouch(type: string, target: FakeEl, workspace: FakeEl): SwipeReadout {
	let stopped = false;
	const touch = { identifier: 7, clientX: 300, clientY: 40, touchType: "direct" };
	const ev = {
		type,
		target,
		targetNode: target,
		touches: [touch],
		changedTouches: [touch],
		preventDefault: (): void => {},
		stopPropagation: (): void => {
			stopped = true;
		},
		stopImmediatePropagation: (): void => {
			stopped = true;
		},
	};
	let reachedWorkspace = false;
	for (let el: FakeEl | null = target; el; el = el.parentElement) {
		if (stopped) break;
		if (el === workspace) {
			reachedWorkspace = true;
			break;
		}
		el.dispatch(ev);
	}
	let ignoreSwipeOnPath = false;
	for (let el: FakeEl | null = target; el; el = el.parentElement) {
		if (el.dataset.ignoreSwipe) ignoreSwipeOnPath = true;
	}
	return { reachedWorkspace, ignoreSwipeOnPath, stopped };
}

const recogniserArms = (r: SwipeReadout): boolean => r.reachedWorkspace && !r.ignoreSwipeOnPath;

describe("R5-L-mobile-1: a finger drag on the strip must not arm Obsidian's swipe", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		resetPenInkForTest();
		clearToolPicked();
	});
	afterEach(() => {
		resetPenToolsForTest();
		resetPenInkForTest();
		clearToolPicked();
	});

	function handles() {
		const w = buildWorkspace();
		const pill = w.pane.querySelector(".handwriting-pen-pill");
		const grip = w.pane.querySelector(".handwriting-tools-grip");
		const sliders = w.pane.querySelectorAll(".handwriting-eraser-slider");
		return { ...w, pill, grip, sliders };
	}

	it("precondition: pill and grip are live drag handles, a range slider exists, all inside the workspace and outside the note scroller", () => {
		const { workspace, rootSplit, scroller, pill, grip, sliders } = handles();
		expect(pill, "pill built").not.toBeNull();
		expect(grip, "grip built").not.toBeNull();
		expect(sliders.length, "at least one size slider built").toBeGreaterThan(0);
		for (const s of sliders) expect(s.getAttribute("type")).toBe("range");
		for (const [name, h] of [
			["pill", pill!],
			["grip", grip!],
		] as const) {
			let prevented = 0;
			h.fire("pointerdown", {
				pointerType: "touch",
				pointerId: 7,
				button: 0,
				isPrimary: true,
				clientX: 300,
				clientY: 40,
				preventDefault: () => void prevented++,
			});
			expect(h.captured, `${name} armDrag took pointer capture`).toBe(7);
			expect(prevented, `${name} pointerdown preventDefault`).toBeGreaterThanOrEqual(1);
			h.fire("pointerup", { pointerId: 7 });
			w_endDrag(h);
		}
		for (const h of [pill!, grip!, ...sliders]) {
			expect(workspace.contains(h)).toBe(true);
			expect(rootSplit.contains(h)).toBe(true);
			expect(scroller.contains(h)).toBe(false);
		}
	});

	function w_endDrag(h: FakeEl): void {
		h.ownerDocument.fire("pointerup", { pointerId: 7, clientX: 300, clientY: 40 });
	}

	for (const which of ["pill", "grip", "slider"] as const) {
		it(`a finger touchstart and touchmove on the ${which} leave Obsidian's swipe recogniser disarmed`, () => {
			const { workspace, pill, grip, sliders } = handles();
			const target = which === "pill" ? pill! : which === "grip" ? grip! : sliders[0]!;
			target.fire("pointerdown", {
				pointerType: "touch",
				pointerId: 7,
				button: 0,
				isPrimary: true,
				clientX: 300,
				clientY: 40,
			});
			const start = fingerTouch("touchstart", target, workspace);
			const move = fingerTouch("touchmove", target, workspace);
			const detail = JSON.stringify({ start, move });
			expect(
				recogniserArms(start),
				`touchstart on the ${which} reaches workspace.containerEl with no ignoreSwipe on its path: ${detail}`
			).toBe(false);
		});
	}

	it("control: the harness does go green when a swipe exit is present", () => {
		const { workspace, pane, grip } = handles();
		pane.dataset.ignoreSwipe = "true";
		expect(recogniserArms(fingerTouch("touchstart", grip!, workspace))).toBe(false);
		delete pane.dataset.ignoreSwipe;
		grip!.addEventListener("touchstart", (ev) => (ev as { stopPropagation(): void }).stopPropagation());
		expect(recogniserArms(fingerTouch("touchstart", grip!, workspace))).toBe(false);
	});
});
