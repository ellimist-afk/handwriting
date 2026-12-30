import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import postcss from "postcss";
import css from "../../styles.css?raw";
import mainSrc from "../main.ts?raw";
import commandsSrc from "../commands/RegisterCommands.ts?raw";
import applySrc from "../PluginApply.ts?raw";
import onloadSrc from "../PluginOnload.ts?raw";
import settingsSrc from "../settings/PluginSettings.ts?raw";
import tabSrc from "../settings/HandwritingSettingTab.ts?raw";
import stripSrc from "./MobileTools.ts?raw";
import buildRestSrc from "./MobileToolsBuildRest.ts?raw";
import buttonsSrc from "./MobileToolsButtons.ts?raw";
import deviceSrc from "./DeviceInput.ts?raw";
import { codeOnly } from "../CodeOnly";
import {
	DEFAULT_FOLD_ORDER,
	MobileTools,
	nibIsLit,
	setStripFoldOrder,
	normalizeFoldOrder,
	type MobileToolsHost,
} from "./MobileTools";
import { type InkPreset } from "../ink/InkPresets";
import { DEFAULT_PEN, HIGHLIGHTER_PEN } from "../ink/PenStyle";
import { deviceHasTouch, setHasTouchForTest } from "./DeviceInput";
import {
	clearPenHardwareSeen,
	deviceHasNeverSeenAPen,
	markPenHardwareSeen,
	markPenSeen,
	penHardwareEverSeen,
	penHardwareSeen,
	penSeenThisSession,
	releaseMouseInkQuietly,
	resetPenToolsForTest,
	setPenToolsMode,
	restorePenHardwareEverSeen,
} from "./PenToolsMode";
import {
	resetNoteZoomControlsForTest,
	setNoteZoomControlsMode,
	setRegularNoteZoomBarMode,
	setRegularNoteZoomOn,
	setZoomBarCanvasEnabled,
} from "./NoteZoomControlsMode";
import { MAX_PINCH_SCALE } from "./PinchScale";
import { setCanvasNoteOverrideForTest, type CanvasNoteOverride } from "./CanvasNoteOverride";
import { refreshNoteZoomControlsAll } from "./MobileTools";
import { foldOrder } from "./MobileTools";
import {
	armMouseInkQuietly,
	clearToolPicked,
	consumeMousePutDown,
	disarmMouseInkQuietly,
	markToolPicked,
	mouseActsAsPen,
	mouseInkEnabled,
	setMouseInk,
	toolIsLit,
	toolPickedHere,
} from "./MouseInk";
import { penInkEnabled, resetPenInkForTest, setPenInk } from "./PenInk";
import { penOnOff } from "./PenCommand";
import { PdfInkController } from "../pdf/PdfInkController";

const icons = vi.hoisted(() => ({ appends: true }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		setIcon: (parent: unknown): void => {
			if (icons.appends) (parent as { createEl(tag: string): unknown }).createEl("svg");
		},
	};
});

beforeEach(() => clearToolPicked());

describe("toolbar visibility while writing", () => {
	beforeEach(() => resetPenToolsForTest());

	it("updates existing strip and collapsed pill between Auto and On without input commands", () => {
		const pane = new FakeEl("div", new FakeDoc());
		const exec = vi.fn();
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ exec }));
		const toolbar = pane.querySelector(".handwriting-mobile-tools")!;
		const pill = pane.querySelector(".handwriting-pen-pill")!;
		strip.setInking(true);
		for (const el of [toolbar, pill]) expect(el.classes.has("is-inking")).toBe(true);
		setPenToolsMode("show");
		for (const el of [toolbar, pill]) expect(el.classes.has("is-inking")).toBe(false);
		strip.setInking(true);
		for (const el of [toolbar, pill]) expect(el.classes.has("is-inking")).toBe(false);
		setPenToolsMode("auto");
		for (const el of [toolbar, pill]) expect(el.classes.has("is-inking")).toBe(true);
		strip.setInking(false);
		for (const el of [toolbar, pill]) expect(el.classes.has("is-inking")).toBe(false);
		expect(exec).not.toHaveBeenCalled();
		strip.destroy();
		const afterDestroy = vi.spyOn(strip, "setInking");
		setPenToolsMode("show");
		expect(afterDestroy).not.toHaveBeenCalled();
	});
});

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
	hasTouch: () => false,
	...over,
});

const fakeNoteViewport = (): NonNullable<MobileToolsHost["noteViewport"]> => ({
	getNoteViewportState: () => ({ zoom: 1, busy: false, fitAvailable: true }),
	zoomNoteBy: () => true,
	resetNoteZoom: () => true,
	fitHandwriting: () => "ok",
});

describe("zoom bar visibility while writing", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		resetNoteZoomControlsForTest();
	});

	it("the zoom group is built when noteViewport is set", () => {
		const pane = new FakeEl("div", new FakeDoc());
		new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport() }));
		const group = pane.querySelector(".handwriting-note-viewport-controls");
		expect(group).not.toBeNull();
		expect(group!.children.filter(c => c.tag === "button").length).toBe(4);
	});

	it("the zoom group does not exist without noteViewport", () => {
		const pane = new FakeEl("div", new FakeDoc());
		new MobileTools(pane as unknown as HTMLElement, fakeHost());
		expect(pane.querySelector(".handwriting-note-viewport-controls")).toBeNull();
	});

	it("auto steps aside with the pen, show never does, hide is always hidden", () => {
		const pane = new FakeEl("div", new FakeDoc());
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport() }));
		const group = pane.querySelector(".handwriting-note-viewport-controls")!;
		strip.setInking(true);
		expect(group.classes.has("is-inking")).toBe(true);
		strip.setInking(false);
		expect(group.classes.has("is-inking")).toBe(false);
		setNoteZoomControlsMode("show");
		strip.setInking(true);
		expect(group.classes.has("is-inking")).toBe(false);
		setNoteZoomControlsMode("hide");
		strip.setInking(false);
		expect(group.classes.has("is-hidden")).toBe(true);
	});

	it("a mode change while inking re-applies the step-aside", () => {
		const pane = new FakeEl("div", new FakeDoc());
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport() }));
		const group = pane.querySelector(".handwriting-note-viewport-controls")!;
		setNoteZoomControlsMode("show");
		strip.setInking(true);
		expect(group.classes.has("is-inking")).toBe(false);
		setNoteZoomControlsMode("auto");
		expect(group.classes.has("is-inking")).toBe(true);
		setNoteZoomControlsMode("show");
		expect(group.classes.has("is-inking")).toBe(false);
	});

	it("a stored hide is honoured from the first paint, and a mode change toggles it live", () => {
		setNoteZoomControlsMode("hide");
		const pane = new FakeEl("div", new FakeDoc());
		new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport() }));
		const group = pane.querySelector(".handwriting-note-viewport-controls")!;
		expect(group.classes.has("is-hidden")).toBe(true);
		setNoteZoomControlsMode("auto");
		expect(group.classes.has("is-hidden")).toBe(false);
	});

	it("the pen strip and the zoom group carry is-inking together in auto, and neither does in show", () => {
		const pane = new FakeEl("div", new FakeDoc());
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport() }));
		const stripEl = pane.querySelector(".handwriting-mobile-tools")!;
		const group = pane.querySelector(".handwriting-note-viewport-controls")!;
		strip.setInking(true);
		expect([stripEl.classes.has("is-inking"), group.classes.has("is-inking")]).toEqual([true, true]);
		strip.setInking(false);
		setPenToolsMode("show");
		setNoteZoomControlsMode("show");
		strip.setInking(true);
		expect([stripEl.classes.has("is-inking"), group.classes.has("is-inking")]).toEqual([false, false]);
		strip.setInking(false);
	});

	it("each side obeys its own mode, independent of the other's", () => {
		const pane = new FakeEl("div", new FakeDoc());
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport() }));
		const stripEl = pane.querySelector(".handwriting-mobile-tools")!;
		const group = pane.querySelector(".handwriting-note-viewport-controls")!;
		setPenToolsMode("auto");
		setNoteZoomControlsMode("show");
		strip.setInking(true);
		expect(stripEl.classes.has("is-inking"), "pen auto steps aside").toBe(true);
		expect(group.classes.has("is-inking"), "zoom show never steps aside").toBe(false);
		strip.setInking(false);
		setPenToolsMode("show");
		setNoteZoomControlsMode("auto");
		strip.setInking(true);
		expect(stripEl.classes.has("is-inking"), "pen show never steps aside").toBe(false);
		expect(group.classes.has("is-inking"), "zoom auto steps aside").toBe(true);
	});

	it("destroy stops the zoom mode watch, exactly like the pen one", () => {
		const pane = new FakeEl("div", new FakeDoc());
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport() }));
		strip.destroy();
		const afterDestroy = vi.spyOn(strip, "setInking");
		setNoteZoomControlsMode("show");
		expect(afterDestroy).not.toHaveBeenCalled();
	});
});

describe("zoom bar ceiling at 800%", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		resetNoteZoomControlsForTest();
	});

	it("the plus button disables at the new ceiling, not at the old 400% or 600%, and the readout shows 800%", () => {
		const pane = new FakeEl("div", new FakeDoc());
		let zoom = 1;
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({
			noteViewport: { ...fakeNoteViewport(), getNoteViewportState: () => ({ zoom, busy: false, fitAvailable: true }) },
		}));
		const buttons = pane.querySelector(".handwriting-note-viewport-controls")!.children.filter(c => c.tag === "button");
		const readout = buttons[1]!, plus = buttons[2]!;

		zoom = 5;
		strip.refreshNow();
		expect(plus.disabled, "500% is past the old 400% ceiling but under the new one").toBe(false);
		expect(readout.textContent).toBe("500%");

		zoom = 7;
		strip.refreshNow();
		expect(plus.disabled, "700% is past the old 600% ceiling but under the new one").toBe(false);
		expect(readout.textContent).toBe("700%");

		zoom = MAX_PINCH_SCALE;
		strip.refreshNow();
		expect(plus.disabled, "800% is the new ceiling").toBe(true);
		expect(readout.textContent).toBe("800%");
	});
});

describe("nibIsLit", () => {
	beforeEach(() => resetPenToolsForTest());

	it("is lit for a pen that has been seen this session, mouse ink off", () => {
		markPenHardwareSeen();
		expect(nibIsLit(fakeHost({ activeTool: () => "pen", mouseInkOn: () => false }), "pen")).toBe(true);
	});

	it("is lit for a mouse user with mouse ink off and no pen seen, ONCE A TOOL IS PICKED", () => {
		markToolPicked();
		expect(nibIsLit(fakeHost({ activeTool: () => "pen", mouseInkOn: () => false }), "pen")).toBe(
			true
		);
	});

	it("is DARK at launch for that same mouse user - nothing picked, nothing lit", () => {
		expect(nibIsLit(fakeHost({ activeTool: () => "pen", mouseInkOn: () => false }), "pen")).toBe(
			false
		);
	});

	it("uses the explicit picked grant for an iPhone finger without claiming pen hardware", () => {
		const phone = fakeHost({
			activeTool: () => "pen",
			fingerInkAvailable: () => true,
		});
		expect(nibIsLit(phone, "pen")).toBe(false);
		markToolPicked();
		expect(nibIsLit(phone, "pen")).toBe(true);
		expect(penHardwareSeen()).toBe(false);
		setPenInk(false);
		expect(nibIsLit(phone, "pen")).toBe(false);
		resetPenInkForTest();
	});

	it("is lit for a mouse user on the highlighter too, pen-less, no arm, once picked", () => {
		markToolPicked();
		expect(
			nibIsLit(
				fakeHost({ activeTool: () => "highlighter", mouseInkOn: () => false }),
				"highlighter"
			)
		).toBe(true);
	});

	it("goes dark when mouse ink is turned off, even after a pen has been seen", () => {
		markPenHardwareSeen();
		const off = fakeHost({ activeTool: () => "pen", mouseInkOn: () => false });
		expect(nibIsLit(off, "pen")).toBe(true);
		clearPenHardwareSeen();
		expect(nibIsLit(off, "pen")).toBe(false);
	});

	it("comes back on the next pen contact - the whole of 'until you touch with your pen'", () => {
		markPenHardwareSeen();
		clearPenHardwareSeen();
		const off = fakeHost({ activeTool: () => "pen", mouseInkOn: () => false });
		expect(nibIsLit(off, "pen")).toBe(false);
		markPenHardwareSeen();
		expect(nibIsLit(off, "pen")).toBe(true);
	});

	it("CLOSED: stays dark after mouse-ink-off, for a device that has held a pen this session", () => {
		markToolPicked();
		markPenHardwareSeen();
		const off = fakeHost({ activeTool: () => "pen", mouseInkOn: () => false });
		expect(nibIsLit(off, "pen")).toBe(true);
		clearPenHardwareSeen();
		expect(nibIsLit(off, "pen")).toBe(false);
	});

	it("leaves the TOOLBAR alone - clearing the light must not take the strip away", () => {
		markPenHardwareSeen();
		expect(penSeenThisSession()).toBe(true);
		clearPenHardwareSeen();
		expect(penSeenThisSession()).toBe(true);
	});

	it("still lights for an armed mouse with no pen, which the clear must not break", () => {
		clearPenHardwareSeen();
		expect(nibIsLit(fakeHost({ activeTool: () => "pen", mouseInkOn: () => true }), "pen")).toBe(
			true
		);
	});

	it("is lit for a mouse user with mouse ink armed, no pen seen", () => {
		expect(nibIsLit(fakeHost({ activeTool: () => "pen", mouseInkOn: () => true }), "pen")).toBe(true);
	});

	it("is dark when the tip is claimed by another mode, even if mouse ink is on", () => {
		expect(
			nibIsLit(
				fakeHost({ activeTool: () => "pen", mouseInkOn: () => true, eraserOn: () => true }),
				"pen"
			)
		).toBe(false);
	});

	it("is dark when the nominal tool is not this nib", () => {
		markPenHardwareSeen();
		expect(nibIsLit(fakeHost({ activeTool: () => "highlighter" }), "pen")).toBe(false);
	});

	it("checks the highlighter independently of the pen", () => {
		expect(
			nibIsLit(fakeHost({ activeTool: () => "highlighter", mouseInkOn: () => true }), "highlighter")
		).toBe(true);
	});
});

interface ElOpts {
	cls?: string;
	text?: string;
	attr?: Record<string, string>;
}

describe("MobileTools: iPhone finger entry", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		resetPenInkForTest();
		clearToolPicked();
	});
	afterEach(() => {
		resetPenInkForTest();
		resetPenToolsForTest();
		clearToolPicked();
	});

	function buildPhone() {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		let active = "pen";
		const execed: string[] = [];
		const focused: boolean[] = [];
		const host = fakeHost({
			activeTool: () => active,
			fingerInkAvailable: () => true,
			exec: (id) => {
				execed.push(id);
				if (id === "handwriting:inline-tool-pen") active = "pen";
				if (id === "handwriting:inline-tool-highlighter") active = "highlighter";
				if (id === "handwriting:inline-tool-pen" || id === "handwriting:inline-tool-highlighter") {
					markToolPicked();
				}
				if (id === "handwriting:pen-ink-toggle") setPenInk(!penInkEnabled());
			},
			setEditorFocus: (on) => void focused.push(on),
		});
		const strip = new MobileTools(pane as unknown as HTMLElement, host);
		return { doc, pane, strip, execed, focused, host };
	}

	it("builds Keyboard before any pen has ever been seen", () => {
		const { pane } = buildPhone();
		expect(penHardwareEverSeen()).toBe(false);
		expect(pane.findByTipLabel("Keyboard mode (pen input off)")).not.toBeNull();
	});

	it("the apparent default Pen tap picks and arms instead of opening its slider", () => {
		const { doc, pane, strip, execed, focused, host } = buildPhone();
		const pen = pane.findByTipLabel("Pen");
		if (!pen) throw new Error("no Pen button");
		expect(nibIsLit(host, "pen")).toBe(false);

		pen.fire("click", { pointerType: "touch" });
		doc.flushFrames();
		expect(execed).toEqual(["handwriting:inline-tool-pen"]);
		expect(toolPickedHere()).toBe(true);
		expect(penInkEnabled()).toBe(true);
		expect(focused).toEqual([false]);
		expect(strip.openNibSlider).toBeNull();
		expect(nibIsLit(host, "pen")).toBe(true);
	});

	it("Keyboard exit can re-enter through Pen or Highlighter", () => {
		const { doc, pane, strip, execed, focused, host } = buildPhone();
		const keyboard = pane.findByTipLabel("Keyboard mode (pen input off)");
		const pen = pane.findByTipLabel("Pen");
		const highlighter = pane.findByTipLabel("Highlighter");
		if (!keyboard || !pen || !highlighter) throw new Error("missing phone tool");

		keyboard.fire("click", { pointerType: "touch" });
		doc.flushFrames();
		expect(penInkEnabled()).toBe(false);
		expect(toolPickedHere()).toBe(false);
		pen.fire("click", { pointerType: "touch" });
		doc.flushFrames();
		expect(penInkEnabled()).toBe(true);
		expect(nibIsLit(host, "pen")).toBe(true);
		expect(strip.openNibSlider, "Pen's pop opened when leaving Keyboard mode").toBeNull();

		keyboard.fire("click", { pointerType: "touch" });
		doc.flushFrames();
		highlighter.fire("click", { pointerType: "touch" });
		doc.flushFrames();
		expect(penInkEnabled()).toBe(true);
		expect(nibIsLit(host, "highlighter")).toBe(true);
		expect(strip.openNibSlider, "Highlighter's pop opened when leaving Keyboard mode").toBeNull();
		expect(execed).toEqual([
			"handwriting:pen-ink-toggle",
			"handwriting:inline-tool-pen",
			"handwriting:pen-ink-toggle",
			"handwriting:pen-ink-toggle",
			"handwriting:inline-tool-highlighter",
			"handwriting:pen-ink-toggle",
		]);
		expect(focused).toEqual([true, false, true, false]);
	});
});

describe("MobileTools: a finger tap lights the nib on a device that has had a pen", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		resetPenInkForTest();
		clearToolPicked();
	});
	afterEach(() => {
		resetPenInkForTest();
		resetPenToolsForTest();
		clearToolPicked();
	});

	function fingerTap(start: "pen" | "highlighter", nib: "pen" | "highlighter") {
		clearToolPicked();
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		let active: string = start;
		const host = fakeHost({
			activeTool: () => active,
			hasTouch: () => true,
			exec: (id) => {
				if (id === "handwriting:inline-tool-pen") active = "pen";
				if (id === "handwriting:inline-tool-highlighter") active = "highlighter";
				if (id === "handwriting:inline-tool-pen" || id === "handwriting:inline-tool-highlighter") markToolPicked();
			},
		});
		const strip = new MobileTools(pane as unknown as HTMLElement, host);
		const button = pane.findByTipLabel(nib === "pen" ? "Pen" : "Highlighter");
		if (!button) throw new Error(`no ${nib} button`);
		const before = button.classList.contains("is-active");
		button.fire("click", { pointerType: "touch" });
		doc.flushFrames();
		const seen = { before, tool: active, pop: strip.openNibSlider, lit: button.classList.contains("is-active") };
		strip.destroy();
		return seen;
	}

	it("tapping Pen or Highlighter with a finger, pen away, lights the button it picks", () => {
		restorePenHardwareEverSeen();
		expect(penHardwareEverSeen(), "premise: this device has had a pen").toBe(true);
		expect(penHardwareSeen(), "premise: no pen has touched this session").toBe(false);
		const highlighter = fingerTap("pen", "highlighter");
		const pen = fingerTap("pen", "pen");
		expect({ highlighter, pen }, "each tap picks its tool and opens its pop; the button goes from dark to lit").toEqual({
			highlighter: { before: false, tool: "highlighter", pop: "highlighter", lit: true },
			pen: { before: false, tool: "pen", pop: "pen", lit: true },
		});
	});

	it("turning mouse ink off still darkens that button", () => {
		restorePenHardwareEverSeen();
		markToolPicked();
		const host = fakeHost({ activeTool: () => "pen", mouseInkOn: () => false });
		const picked = nibIsLit(host, "pen");
		clearPenHardwareSeen();
		expect({ picked, mouseInkOff: nibIsLit(host, "pen") }, "lit once picked, dark after mouse ink goes off").toEqual({
			picked: true,
			mouseInkOff: false,
		});
	});

	it("on a device that never had a pen, a finger tap on the current nib changes nothing but its pop", () => {
		expect(deviceHasNeverSeenAPen(), "premise: this device has never had a pen").toBe(true);
		const seen: Record<string, unknown> = {};
		for (const nib of ["pen", "highlighter"] as const) {
			clearToolPicked();
			const doc = new FakeDoc();
			const pane = new FakeEl("div", doc);
			const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ activeTool: () => nib, hasTouch: () => true }));
			const button = pane.findByTipLabel(nib === "pen" ? "Pen" : "Highlighter");
			if (!button) throw new Error(`no ${nib} button`);
			button.fire("click", { pointerType: "touch" });
			doc.flushFrames();
			const mouseDraws = mouseActsAsPen("mouse", toolIsLit(penInkEnabled()), deviceHasNeverSeenAPen());
			seen[nib] = { lit: button.classList.contains("is-active"), picked: toolPickedHere(), mouseDraws, pop: strip.openNibSlider };
			strip.destroy();
		}
		expect(seen, "no light, no pick, the mouse still selects text; the pop opens").toEqual({
			pen: { lit: false, picked: false, mouseDraws: false, pop: "pen" },
			highlighter: { lit: false, picked: false, mouseDraws: false, pop: "highlighter" },
		});
	});
});

class FakeDoc {
	readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
	readonly frames: Array<() => void> = [];
	readonly defaultView = {
		requestAnimationFrame: (cb: () => void): number => {
			this.frames.push(cb);
			return this.frames.length;
		},
	};
	addEventListener(type: string, fn: (ev: unknown) => void): void {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	removeEventListener(): void {}
	fire(type: string, ev: Record<string, unknown> = {}): void {
		const event = { type, preventDefault: (): void => {}, pointerType: "mouse", ...ev };
		for (const fn of this.listeners.get(type) ?? []) fn(event);
	}
	flushFrames(): void {
		for (let i = 0; i < 20 && this.frames.length > 0; i++) {
			const due = this.frames.splice(0, this.frames.length);
			for (const cb of due) cb();
		}
	}
}

class FakeEl {
	readonly children: FakeEl[] = [];
	readonly classes = new Set<string>();
	readonly attrs = new Map<string, string>();
	readonly dataset: Record<string, string> = {};
	readonly style: Record<string, string> = {};
	readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
	textContent = "";
	value = "";
	hidden = false;
	disabled = false;
	readonly offsetWidth = 0;
	readonly offsetLeft = 0;
	readonly classList = {
		add: (c: string): void => void this.classes.add(c),
		remove: (c: string): void => void this.classes.delete(c),
		contains: (c: string): boolean => this.classes.has(c),
		toggle: (c: string, on?: boolean): boolean => {
			const want = on ?? !this.classes.has(c);
			if (want) this.classes.add(c);
			else this.classes.delete(c);
			return want;
		},
	};

	constructor(
		readonly tag: string,
		readonly ownerDocument: FakeDoc,
		opts: ElOpts = {}
	) {
		for (const c of (opts.cls ?? "").split(" ").filter(Boolean)) this.classes.add(c);
		for (const [k, v] of Object.entries(opts.attr ?? {})) this.attrs.set(k, v);
		if (opts.text !== undefined) this.textContent = opts.text;
	}

	createEl(tag: string, opts: ElOpts = {}): FakeEl {
		const el = new FakeEl(tag, this.ownerDocument, opts);
		this.children.push(el);
		return el;
	}
	createDiv(opts: ElOpts = {}): FakeEl {
		return this.createEl("div", opts);
	}
	createSpan(opts: ElOpts = {}): FakeEl {
		return this.createEl("span", opts);
	}
	get firstChild(): FakeEl | null {
		return this.children[0] ?? null;
	}
	insertBefore(node: FakeEl, ref: FakeEl | null): FakeEl {
		const had = this.children.indexOf(node);
		if (had >= 0) this.children.splice(had, 1);
		const at = ref ? this.children.indexOf(ref) : -1;
		if (at < 0) this.children.push(node);
		else this.children.splice(at, 0, node);
		return node;
	}
	empty(): void {
		this.children.length = 0;
		this.textContent = "";
	}
	remove(): void {}
	setText(t: string): void {
		this.children.length = 0;
		this.textContent = t;
	}
	setCssStyles(styles: Record<string, string>): void {
		Object.assign(this.style, styles);
	}
	rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
		return this.rect;
	}
	captured: number | null = null;
	setPointerCapture(id: number): void {
		this.captured = id;
	}
	releasePointerCapture(id: number): void {
		if (this.captured === id) this.captured = null;
	}
	addClass(c: string): void {
		this.classes.add(c);
	}
	removeClass(c: string): void {
		this.classes.delete(c);
	}
	toggleClass(c: string, on: boolean): void {
		this.classList.toggle(c, on);
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
	}
	getAttribute(k: string): string | null {
		return this.attrs.get(k) ?? null;
	}
	removeAttribute(k: string): void {
		this.attrs.delete(k);
	}
	querySelector(sel: string): FakeEl | null {
		for (const kid of this.children) {
			const hit = sel.startsWith(".") ? kid.classes.has(sel.slice(1)) : kid.tag === sel;
			if (hit) return kid;
			const deep = kid.querySelector(sel);
			if (deep) return deep;
		}
		return null;
	}
	contains(node: unknown): boolean {
		if (node === this) return true;
		return this.children.some((kid) => kid.contains(node));
	}
	addEventListener(type: string, fn: (ev: unknown) => void): void {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	removeEventListener(): void {}
	fire(type: string, ev: Record<string, unknown> = {}): void {
		const event = {
			type,
			preventDefault: (): void => {},
			stopPropagation: (): void => {},
			pointerType: "mouse",
			target: this,
			...ev,
		};
		for (const fn of this.listeners.get(type) ?? []) fn(event);
	}
	findByTipLabel(label: string): FakeEl | null {
		for (const kid of this.children) {
			if (kid.dataset.tipLabel === label) return kid;
			const deep = kid.findByTipLabel(label);
			if (deep) return deep;
		}
		return null;
	}
}

describe("MobileTools: a dimmed button's refused click corrects the stale class", () => {
	beforeEach(() => resetPenToolsForTest());

	const buildStrip = (
		redo: { value: boolean }
	): { doc: FakeDoc; execed: string[]; redoBtn: FakeEl } => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const execed: string[] = [];
		const host = fakeHost({
			canRedo: () => redo.value,
			exec: (id: string) => void execed.push(id),
		});
		new MobileTools(pane as unknown as HTMLElement, host);
		const redoBtn = pane.findByTipLabel("Redo");
		if (!redoBtn) throw new Error("no Redo button was built");
		return { doc, execed, redoBtn };
	};

	it("dims Redo on the wasted press, once the redo stack went away underneath it", () => {
		const redo = { value: true };
		const { doc, execed, redoBtn } = buildStrip(redo);
		expect(redoBtn.classes.has("is-disabled")).toBe(false);

		redo.value = false;
		doc.flushFrames();
		expect(redoBtn.classes.has("is-disabled")).toBe(false);

		redoBtn.fire("click");
		doc.flushFrames();

		expect(execed).not.toContain("editor:redo");
		expect(redoBtn.classes.has("is-disabled")).toBe(true);
		expect(redoBtn.getAttribute("aria-disabled")).toBe("true");
	});

	it("still runs Redo, and leaves it undimmed, while the redo stack is really there", () => {
		const redo = { value: true };
		const { doc, execed, redoBtn } = buildStrip(redo);

		redoBtn.fire("click");
		doc.flushFrames();

		expect(execed).toContain("editor:redo");
		expect(redoBtn.classes.has("is-disabled")).toBe(false);
		expect(redoBtn.getAttribute("aria-disabled")).toBe("false");
	});
});

describe("MobileTools: the collapsed pill wears one tool, not all of them", () => {
	beforeEach(() => resetPenToolsForTest());
	afterEach(() => {
		icons.appends = true;
	});

	const svgCount = (el: FakeEl): number => el.children.filter((k) => k.tag === "svg").length;

	const buildPill = (over: Partial<MobileToolsHost>): { strip: MobileTools; pill: FakeEl } => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost(over));
		const pill = pane.querySelector(".handwriting-pen-pill");
		if (!pill) throw new Error("no pen pill was built");
		return { strip, pill };
	};

	it("swaps the pill's icon on a tool change instead of stacking a second one", () => {
		markPenHardwareSeen();
		const tool = { value: "pen" };
		const lasso = { value: false };
		const { strip, pill } = buildPill({
			activeTool: () => tool.value,
			lassoOn: () => lasso.value,
		});

		expect(pill.dataset.icon).toBe("pen");
		expect(svgCount(pill)).toBe(1);

		tool.value = "highlighter";
		strip.refreshNow();
		expect(pill.dataset.icon).toBe("highlighter");

		lasso.value = true;
		strip.refreshNow();
		expect(pill.dataset.icon).toBe("lasso");

		expect(svgCount(pill)).toBe(1);

		expect(pill.querySelector(".handwriting-sr-only")?.textContent).toBe("Lasso tools");
		expect(pill.dataset.tipLabel).toBe("Lasso tools");
	});

	it("still falls back to the glyph when the icon renders nothing", () => {
		icons.appends = false;
		markPenHardwareSeen();
		const tool = { value: "pen" };
		const { strip, pill } = buildPill({ activeTool: () => tool.value });
		expect(svgCount(pill)).toBe(0);
		expect(pill.textContent).toBe("P");

		tool.value = "highlighter";
		strip.refreshNow();

		expect(pill.dataset.icon).toBe("highlighter");
		expect(svgCount(pill)).toBe(0);
		expect(pill.textContent).toBe("H");
		expect(pill.querySelector(".handwriting-sr-only")?.textContent).toBe("Highlighter tools");
	});
});

describe("MobileTools: the eraser pop opens on a deliberate switch, not on mount", () => {
	beforeEach(() => resetPenToolsForTest());

	const eraserPop = (pane: FakeEl): FakeEl => {
		const pop = pane.querySelector(".handwriting-slider-pop");
		if (!pop) throw new Error("no slider pop was built");
		const label = pop.querySelector("input")?.getAttribute("aria-label");
		if (label !== "Eraser size") throw new Error(`first pop is ${label}, not the eraser's`);
		return pop;
	};

	const buildStrip = (over: Partial<MobileToolsHost>): { strip: MobileTools; pop: FakeEl } => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost(over));
		return { strip, pop: eraserPop(pane) };
	};

	it("stays shut on a strip mounted while the eraser is already on", () => {
		const { strip, pop } = buildStrip({ eraserOn: () => true });

		expect(pop.classes.has("is-showing")).toBe(false);

		strip.refreshNow();
		expect(pop.classes.has("is-showing")).toBe(false);
	});

	it("still opens when the eraser is switched on while the strip is up", () => {
		const on = { value: false };
		const { strip, pop } = buildStrip({ eraserOn: () => on.value });

		expect(pop.classes.has("is-showing")).toBe(false);

		on.value = true;
		strip.refreshNow();

		expect(pop.classes.has("is-showing")).toBe(true);
	});
});

describe("MobileTools: a refresh does not write into the slider under a finger", () => {
	beforeEach(() => resetPenToolsForTest());

	const findByAria = (el: FakeEl, aria: string): FakeEl | null => {
		if (el.getAttribute("aria-label") === aria) return el;
		for (const kid of el.children) {
			const hit = findByAria(kid, aria);
			if (hit) return hit;
		}
		return null;
	};
	const popFor = (el: FakeEl, aria: string): FakeEl => {
		for (const kid of el.children) {
			if (kid.classes.has("handwriting-slider-pop") && findByAria(kid, aria)) return kid;
			try {
				return popFor(kid, aria);
			} catch {
			}
		}
		throw new Error(`no pop was built for ${aria}`);
	};

	interface Row {
		aria: string;
		dragTo: string;
		away: number;
		awayShown: string;
	}
	const DECIMALS: Record<string, number> = {
		"Eraser size": 0,
		"Pen size": 1,
		"Highlighter size": 0,
	};
	const shown = (aria: string, v: string): string =>
		`${Number(v).toFixed(DECIMALS[aria] ?? 0)}px`;

	const ROWS: Row[] = [
		{ aria: "Eraser size", dragTo: "20", away: 40, awayShown: "40" },
		{ aria: "Pen size", dragTo: "3.36", away: 1, awayShown: "2.2" },
		{ aria: "Highlighter size", dragTo: "9", away: 1, awayShown: "16" },
	];

	interface Rig {
		doc: FakeDoc;
		strip: MobileTools;
		pop: FakeEl;
		input: FakeEl;
		stored: () => number;
		moveUnderTheDrag: (to: number) => void;
		refreshes: () => number;
		sets: () => number;
	}

	const rigFor = (aria: string): Rig => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const nib = aria === "Highlighter size" ? "highlighter" : "pen";
		const sizes: Record<string, number> = { pen: 1, highlighter: 1 };
		const eraser = { on: false, radius: 10 };
		let refreshes = 0;
		let sets = 0;
		const host = fakeHost({
			recordingOn: () => {
				refreshes++;
				return false;
			},
			activeTool: () => nib,
			eraserOn: () => eraser.on,
			eraserRadiusPx: () => eraser.radius,
			setEraserRadiusPx: (px: number) => {
				sets++;
				eraser.radius = px;
			},
			inkSizeMult: (tool: string) => sizes[tool] ?? 1,
			setInkSizeMult: (tool: string, mult: number) => {
				sets++;
				sizes[tool] = mult;
			},
		});
		const strip = new MobileTools(pane as unknown as HTMLElement, host);
		const pop = popFor(pane, aria);
		const input = findByAria(pop, aria);
		if (!input) throw new Error(`no input for ${aria}`);
		if (aria === "Eraser size") {
			eraser.on = true;
			strip.refreshNow();
		} else {
			const label = nib === "pen" ? "Pen" : "Highlighter";
			const btn = pane.findByTipLabel(label);
			if (!btn) throw new Error(`no ${label} button was built`);
			btn.fire("click", { pointerType: "touch" });
			doc.flushFrames();
		}
		const stored = (): number => (aria === "Eraser size" ? eraser.radius : sizes[nib]!);
		const moveUnderTheDrag = (to: number): void => {
			if (aria === "Eraser size") eraser.radius = to;
			else sizes[nib] = to;
		};
		return {
			doc,
			strip,
			pop,
			input,
			stored,
			moveUnderTheDrag,
			refreshes: () => refreshes,
			sets: () => sets,
		};
	};

	describe("the pop is flat: no rotated slot, and the value on its own row", () => {
		const shapeOf = (pop: FakeEl): string[] =>
			pop.children.map((k) => {
				if (k.tag === "input") return `input[${k.getAttribute("type")}]`;
				return [...k.classes].join(".");
			});

		for (const row of ROWS) {
			it(`builds ${row.aria} as a flat row, not a rotated slot`, () => {
				const rig = rigFor(row.aria);
				const shape = shapeOf(rig.pop);
				expect(shape.join(" ")).not.toContain("handwriting-slider-slot");
				expect(shape.join(" ")).not.toContain("handwriting-slider-val");
				expect(rig.pop.querySelector(".handwriting-slider-slot")).toBeNull();
				expect(rig.pop.querySelector(".handwriting-slider-val")).toBeNull();
				expect(rig.pop.children.some((k) => k.tag === "input")).toBe(true);
			});
		}

		it("reads slider, value, rule, saved pens, rule, palette", () => {
			const rig = rigFor("Pen size");
			expect(shapeOf(rig.pop)).toEqual([
				"input[range]",
				"handwriting-slider-num",
				"handwriting-pop-rule",
				"handwriting-pop-presets",
				"handwriting-pop-rule",
				"handwriting-pop-colors",
			]);
		});

		it("gives the eraser its chips and its slider, and no hairlines", () => {
			const rig = rigFor("Eraser size");
			expect(shapeOf(rig.pop)).toEqual([
				"handwriting-mode-chips",
				"input[range]",
				"handwriting-slider-num",
			]);
		});

		for (const row of ROWS) {
			it(`keeps ${row.aria}'s own range and step`, () => {
				const rig = rigFor(row.aria);
				const min = Number(rig.input.getAttribute("min"));
				const max = Number(rig.input.getAttribute("max"));
				const step = Number(rig.input.getAttribute("step"));
				expect(max).toBeGreaterThan(min);
				expect(step).toBeGreaterThan(0);
				expect(rig.input.getAttribute("aria-label")).toBe(row.aria);
			});
		}
	});

	describe("the slider shows its own value", () => {
		const BASE: Record<string, number | null> = {
			"Eraser size": null,
			"Pen size": DEFAULT_PEN.baseWidth,
			"Highlighter size": HIGHLIGHTER_PEN.baseWidth,
		};

		const numOf = (rig: Rig, aria: string): FakeEl => {
			const num = rig.pop.querySelector(".handwriting-slider-num");
			expect(num, `the ${aria} pop has no readout`).not.toBeNull();
			return num!;
		};

		for (const row of ROWS) {
			it(`shows ${row.aria}'s value at both ends of its range and while dragged`, () => {
				const rig = rigFor(row.aria);
				const num = numOf(rig, row.aria);
				const min = rig.input.getAttribute("min");
				const max = rig.input.getAttribute("max");
				expect(min, `${row.aria} has no min`).not.toBeNull();
				expect(max, `${row.aria} has no max`).not.toBeNull();
				for (const v of [min!, max!, row.dragTo]) {
					rig.input.fire("pointerdown");
					rig.input.value = v;
					rig.input.fire("input");
					expect(num.textContent).toBe(shown(row.aria, v));
				}
			});
		}

		for (const row of ROWS) {
			it(`follows the refresh that writes ${row.aria} once the finger lifts`, () => {
				const rig = rigFor(row.aria);
				const num = numOf(rig, row.aria);

				rig.input.fire("pointerdown");
				rig.input.value = row.dragTo;
				rig.input.fire("input");
				rig.moveUnderTheDrag(row.away);
				rig.strip.refreshNow();
				expect(rig.input.value).toBe(row.dragTo);
				expect(num.textContent).toBe(shown(row.aria, rig.input.value));

				rig.doc.fire("pointerup");
				rig.moveUnderTheDrag(row.away);
				rig.strip.refreshNow();
				expect(rig.input.value).toBe(row.awayShown);
				expect(num.textContent).toBe(shown(row.aria, row.awayShown));
			});
		}

		for (const row of ROWS) {
			it(`reports ${row.aria} to the host once, unchanged, with the readout present`, () => {
				const rig = rigFor(row.aria);
				const num = numOf(rig, row.aria);

				const before = rig.sets();
				rig.input.fire("pointerdown");
				rig.input.value = row.dragTo;
				rig.input.fire("input");
				expect(rig.sets() - before, "one input event, one setter call").toBe(1);
				expect(num.textContent).toBe(shown(row.aria, row.dragTo));

				const base = BASE[row.aria];
				expect(base, `${row.aria} has no base recorded here`).not.toBeUndefined();
				const want =
					base === null
						? Number(row.dragTo)
						: Math.round((Number(row.dragTo) / base!) * 1000) / 1000;
				expect(rig.stored()).toBe(want);
			});
		}

		const src = codeOnly(stripSrc).replace(/\r\n/g, "\n");

		it("paints the readout with one textContent write and no measurement", () => {
			const at = src.indexOf("const paintValue = (");
			expect(at, "paintValue is gone from MobileTools.ts").toBeGreaterThan(-1);
			const end = src.indexOf("};", at);
			expect(end, "paintValue's body has no end").toBeGreaterThan(at);
			const body = src.slice(at, end);
			expect(body).toContain("textContent");
			expect(body).not.toMatch(
				/offsetWidth|getBoundingClientRect|getComputedStyle|ResizeObserver|requestAnimationFrame/
			);
		});

		it("paints it from the input event that already reports the value", () => {
			const built = codeOnly(stripSrc + "\n" + buildRestSrc).replace(/\r\n/g, "\n");
			const at = built.indexOf('input.addEventListener("input"');
			expect(at, "the slider's input listener is gone").toBeGreaterThan(-1);
			const end = built.indexOf("});", at);
			expect(end, "the input listener has no end").toBeGreaterThan(at);
			const body = built.slice(at, end);
			expect(body).toContain("paintValue(parts)");
			expect(body).toContain("onValue(Number(input.value), false)");
		});
	});

	for (const row of ROWS) {
		it(`leaves the ${row.aria} slider alone while it is held`, () => {
			const rig = rigFor(row.aria);

			expect(rig.pop.classes.has("is-showing")).toBe(true);
			const min = Number(rig.input.getAttribute("min"));
			const step = Number(rig.input.getAttribute("step"));
			const steps = (Number(row.dragTo) - min) / step;
			expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-9);

			const before = rig.stored();
			rig.input.fire("pointerdown");
			rig.input.value = row.dragTo;
			rig.input.fire("input");
			expect(rig.stored()).not.toBe(before);

			rig.moveUnderTheDrag(row.away);
			const ran = rig.refreshes();
			rig.strip.refreshNow();

			expect(rig.refreshes()).toBeGreaterThan(ran);
			expect(rig.input.value).toBe(row.dragTo);

			rig.doc.fire("pointerup");
			rig.strip.refreshNow();
			expect(rig.input.value).toBe(row.awayShown);
		});
	}
});

describe("MobileTools: tapping the eraser while it is already active", () => {
	beforeEach(() => resetPenToolsForTest());

	const descendants = (el: FakeEl): FakeEl[] =>
		el.children.flatMap((kid) => [kid, ...descendants(kid)]);

	const eraserPop = (pane: FakeEl): FakeEl => {
		const hit = descendants(pane).find(
			(el) =>
				el.classes.has("handwriting-slider-pop") &&
				descendants(el).some((kid) => kid.getAttribute("aria-label") === "Eraser size")
		);
		if (!hit) throw new Error("no eraser pop was built");
		return hit;
	};

	const buildStrip = (
		eraser: { value: boolean }
	): {
		doc: FakeDoc;
		execed: string[];
		tools: MobileTools;
		btn: FakeEl;
		pop: FakeEl;
		pickUp: () => void;
	} => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const execed: string[] = [];
		const host = fakeHost({
			eraserOn: () => eraser.value,
			exec: (id: string) => {
				execed.push(id);
				if (id === "handwriting:inline-tool-eraser") eraser.value = !eraser.value;
			},
		});
		const tools = new MobileTools(pane as unknown as HTMLElement, host);
		const btn = pane.findByTipLabel("Eraser");
		if (!btn) throw new Error("no Eraser button was built");
		const pickUp = (): void => {
			eraser.value = true;
			tools.refreshNow();
		};
		return { doc, execed, tools, btn, pop: eraserPop(pane), pickUp };
	};

	for (const ptr of ["touch", "pen"]) {
		it(`switches the eraser off on a ${ptr} tap while the pop is showing`, () => {
			const eraser = { value: false };
			const { doc, execed, btn, pop, pickUp } = buildStrip(eraser);
			pickUp();
			expect(pop.classes.has("is-showing")).toBe(true);

			btn.fire("click", { pointerType: ptr });
			doc.flushFrames();

			expect(execed).toContain("handwriting:inline-tool-eraser");
			expect(eraser.value).toBe(false);
			expect(pop.classes.has("is-showing")).toBe(false);
		});
	}

	it("reopens the pop instead, in one tap, once pen contact has closed it", () => {
		const eraser = { value: false };
		const { doc, execed, tools, btn, pop, pickUp } = buildStrip(eraser);
		pickUp();
		expect(pop.classes.has("is-showing")).toBe(true);

		tools.closeInkSliders();
		doc.flushFrames();
		expect(pop.classes.has("is-showing")).toBe(false);
		expect(eraser.value).toBe(true);

		btn.fire("click", { pointerType: "touch" });
		doc.flushFrames();

		expect(execed).not.toContain("handwriting:inline-tool-eraser");
		expect(eraser.value).toBe(true);
		expect(pop.classes.has("is-showing")).toBe(true);
	});

	for (const showing of [true, false]) {
		it(`still switches the eraser off on a mouse click, pop ${
			showing ? "showing" : "hidden"
		}`, () => {
			const eraser = { value: false };
			const { doc, execed, tools, btn, pop, pickUp } = buildStrip(eraser);
			pickUp();
			if (!showing) {
				tools.closeInkSliders();
				doc.flushFrames();
			}
			expect(pop.classes.has("is-showing")).toBe(showing);
			expect(eraser.value).toBe(true);

			btn.fire("click", { pointerType: "mouse" });
			doc.flushFrames();

			expect(execed).toContain("handwriting:inline-tool-eraser");
			expect(eraser.value).toBe(false);
		});
	}
});

describe("MobileTools: the nib light follows mouse ink going off", () => {
	beforeEach(() => resetPenToolsForTest());

	const rig = (): {
		doc: FakeDoc;
		btn: FakeEl;
		mouseInk: { value: boolean };
		toasts: string[];
	} => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const mouseInk = { value: false };
		const toasts: string[] = [];
		const exec = (id: string): void => {
			if (id === "handwriting:inline-tool-pen") {
				markPenSeen();
				toasts.push("Handwriting: pen");
			}
			if (id === "handwriting:mouse-ink-toggle") {
				const on = !mouseInk.value;
				mouseInk.value = on;
				if (on) markPenSeen();
				toasts.push(on ? "Handwriting: pen" : "Handwriting: cursor");
			}
		};
		const host = fakeHost({
			exec,
			activeTool: () => "pen",
			mouseInkOn: () => mouseInk.value,
			armMouseInkQuietly: () => {
				mouseInk.value = true;
				markPenSeen();
			},
			disarmMouseInkQuietly: () => {
				mouseInk.value = false;
				clearPenHardwareSeen();
				clearToolPicked();
			},
			toast: (message: string) => {
				toasts.push(message);
			},
		});
		new MobileTools(pane as unknown as HTMLElement, host);
		const btn = pane.findByTipLabel("Pen");
		if (!btn) throw new Error("no Pen button was built");
		return { doc, btn, mouseInk, toasts };
	};

	it("goes dark when a mouse click hands the tip back to text", () => {
		const { doc, btn, mouseInk, toasts } = rig();

		expect(btn.classes.has("is-active")).toBe(false);

		btn.fire("click", { pointerType: "mouse" });
		doc.flushFrames();
		expect(mouseInk.value).toBe(true);
		expect(btn.classes.has("is-active")).toBe(true);

		btn.fire("click", { pointerType: "mouse" });
		doc.flushFrames();

		expect(mouseInk.value).toBe(false);
		expect(toasts.at(-1)).toBe("Handwriting: cursor");

		expect(btn.classes.has("is-active")).toBe(false);
	});

	it("stays lit for a real pen with mouse ink off", () => {
		markPenHardwareSeen();
		const { btn, mouseInk } = rig();
		expect(mouseInk.value).toBe(false);
		expect(btn.classes.has("is-active")).toBe(true);
	});
});

describe("MobileTools: hover previews a nib that can ink, and no other", () => {
	let timers: Array<{ id: number; fn: () => void }> = [];
	let priorWindow: unknown;

	beforeEach(() => {
		resetPenToolsForTest();
		timers = [];
		let next = 1;
		priorWindow = (globalThis as Record<string, unknown>).window;
		(globalThis as Record<string, unknown>).window = {
			setTimeout: (fn: () => void): number => {
				const id = next++;
				timers.push({ id, fn });
				return id;
			},
			clearTimeout: (id: number): void => {
				const at = timers.findIndex((t) => t.id === id);
				if (at >= 0) timers.splice(at, 1);
			},
		};
	});

	afterEach(() => {
		(globalThis as Record<string, unknown>).window = priorWindow;
	});

	const flushTimers = (): void => {
		const due = timers.splice(0, timers.length);
		for (const t of due) t.fn();
	};

	const rig = (
		over: Partial<MobileToolsHost> = {}
	): {
		doc: FakeDoc;
		strip: MobileTools;
		btn: FakeEl;
		mouseInk: { value: boolean };
		armed: string[];
	} => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const mouseInk = { value: false };
		const armed: string[] = [];
		const host = fakeHost({
			activeTool: () => "pen",
			mouseInkOn: () => mouseInk.value,
			armMouseInkQuietly: () => {
				armed.push("quiet");
				mouseInk.value = true;
			},
			...over,
		});
		const strip = new MobileTools(pane as unknown as HTMLElement, host);
		const btn = pane.findByTipLabel("Pen");
		if (!btn) throw new Error("no Pen button was built");
		return { doc, strip, btn, mouseInk, armed };
	};

	it("a plain mouse with ink off is offered the preview once a tool is picked", () => {
		markToolPicked();
		const { doc, strip, btn } = rig();
		doc.flushFrames();
		expect(btn.classes.has("is-active")).toBe(true);
		btn.fire("pointerenter", { pointerType: "mouse" });
		doc.flushFrames();
		expect(strip.openNibSlider).toBe("pen");
	});

	it("a plain mouse at launch is offered nothing - no tool has been picked yet", () => {
		const { doc, strip, btn } = rig();
		doc.flushFrames();
		expect(btn.classes.has("is-active")).toBe(false);
		btn.fire("pointerenter", { pointerType: "mouse" });
		doc.flushFrames();
		expect(strip.openNibSlider).toBe(null);
	});

	it("a plain mouse in keyboard mode is offered nothing - nothing inks there, pen-less grant included", () => {
		const { doc, strip, btn } = rig({ penInksHere: () => false });
		doc.flushFrames();
		expect(btn.classes.has("is-active")).toBe(false);
		btn.fire("pointerenter", { pointerType: "mouse" });
		doc.flushFrames();
		expect(strip.openNibSlider).toBe(null);
	});

	it("a PEN in keyboard mode is offered nothing either - the pop previews what the tip can do", () => {
		markPenHardwareSeen();
		const { doc, strip, btn } = rig({ penInksHere: () => false });
		doc.flushFrames();
		expect(btn.classes.has("is-active")).toBe(false);
		btn.fire("pointerenter", { pointerType: "pen" });
		doc.flushFrames();
		expect(strip.openNibSlider, "keyboard mode dropped a size slider").toBe(null);
	});

	it("a mouse with ink armed still gets its preview", () => {
		const { doc, strip, btn, mouseInk } = rig();
		mouseInk.value = true;
		strip.refreshNow();
		expect(btn.classes.has("is-active")).toBe(true);
		btn.fire("pointerenter", { pointerType: "mouse" });
		doc.flushFrames();
		expect(strip.openNibSlider).toBe("pen");
	});

	it("a real pen gets its preview with mouse ink off", () => {
		markPenHardwareSeen();
		const { doc, strip, btn, mouseInk } = rig();
		expect(mouseInk.value).toBe(false);
		btn.fire("pointerenter", { pointerType: "mouse" });
		doc.flushFrames();
		expect(strip.openNibSlider).toBe("pen");
	});

	it("a pen hovering the glass gets it too", () => {
		markPenHardwareSeen();
		const { doc, strip, btn } = rig();
		btn.fire("pointerenter", { pointerType: "pen" });
		doc.flushFrames();
		expect(strip.openNibSlider).toBe("pen");
	});

	it("leaving a previewed nib still closes the pop on the timer", () => {
		markPenHardwareSeen();
		const { doc, strip, btn } = rig();
		btn.fire("pointerenter", { pointerType: "mouse" });
		doc.flushFrames();
		expect(strip.openNibSlider).toBe("pen");
		btn.fire("pointerleave", { pointerType: "mouse" });
		flushTimers();
		doc.flushFrames();
		expect(strip.openNibSlider).toBe(null);
	});

	it("a tap-opened pop survives a hover that can no longer open one", () => {
		const { doc, strip, btn } = rig();
		btn.fire("click", { pointerType: "touch" });
		doc.flushFrames();
		expect(strip.openNibSlider).toBe("pen");
		btn.fire("pointerenter", { pointerType: "mouse" });
		btn.fire("pointerleave", { pointerType: "mouse" });
		flushTimers();
		doc.flushFrames();
		expect(strip.openNibSlider).toBe("pen");
	});

	it("clicking an unlit nib still arms mouse ink", () => {
		const { doc, strip, btn, mouseInk, armed } = rig({
			activeTool: () => "highlighter",
		});
		expect(mouseInk.value).toBe(false);
		btn.fire("click", { pointerType: "mouse" });
		doc.flushFrames();
		expect(armed).toEqual(["quiet"]);
		expect(mouseInk.value).toBe(true);
		expect(strip.openNibSlider).toBe("pen");
	});
});

describe("MobileTools: a mouse putting a tip tool down gets its cursor back", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		consumeMousePutDown();
	});

	const TOOLS = [
		{ label: "Eraser", id: "handwriting:inline-tool-eraser", key: "eraserOn" },
		{ label: "Lasso", id: "handwriting:inline-tool-lasso", key: "lassoOn" },
		{ label: "Insert space", id: "handwriting:inline-tool-space", key: "spaceOn" },
		{ label: "Pan", id: "handwriting:inline-tool-pan", key: "panOn" },
	] as const;

	const rig = (
		tool: (typeof TOOLS)[number],
		opts: { active: boolean; inkOn: boolean }
	): {
		btn: FakeEl;
		doc: FakeDoc;
		disarmed: number;
		armed: number;
		execed: string[];
		putDownFlagAtExec: boolean | null;
	} => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const state = { active: opts.active, ink: opts.inkOn };
		const counts = { disarmed: 0, armed: 0 };
		const execed: string[] = [];
		let putDownFlagAtExec: boolean | null = null;
		const host = fakeHost({
			[tool.key]: () => state.active,
			mouseInkOn: () => state.ink,
			exec: (id: string) => {
				execed.push(id);
				if (id === tool.id) {
					putDownFlagAtExec = consumeMousePutDown();
					state.active = !state.active;
				}
			},
			armMouseInkQuietly: () => {
				counts.armed++;
				state.ink = true;
			},
			disarmMouseInkQuietly: () => {
				counts.disarmed++;
				state.ink = false;
			},
		} as Partial<MobileToolsHost>);
		new MobileTools(pane as unknown as HTMLElement, host);
		const btn = pane.findByTipLabel(tool.label);
		if (!btn) throw new Error(`no ${tool.label} button was built`);
		return {
			btn,
			doc,
			get disarmed() {
				return counts.disarmed;
			},
			get armed() {
				return counts.armed;
			},
			execed,
			get putDownFlagAtExec() {
				return putDownFlagAtExec;
			},
		};
	};

	for (const tool of TOOLS) {
		it(`${tool.label}: a mouse click while active hands the cursor back`, () => {
			const r = rig(tool, { active: true, inkOn: true });
			r.btn.fire("click", { pointerType: "mouse" });
			expect(r.execed).toContain(tool.id);
			expect(r.disarmed).toBe(1);
		});

		it(`${tool.label}: a mouse put-down tells the command its toast is wrong, before the command runs`, () => {
			const r = rig(tool, { active: true, inkOn: true });
			r.btn.fire("click", { pointerType: "mouse" });
			expect(r.putDownFlagAtExec).toBe(true);
		});

		it(`${tool.label}: a mouse click while INACTIVE still arms, unchanged`, () => {
			const r = rig(tool, { active: false, inkOn: false });
			r.btn.fire("click", { pointerType: "mouse" });
			expect(r.armed).toBe(1);
			expect(r.disarmed).toBe(0);
			expect(r.putDownFlagAtExec).toBe(false);
		});

		for (const ptr of ["pen", "touch"] as const) {
			it(`${tool.label}: a ${ptr} click while active does NOT touch mouse ink`, () => {
				const r = rig(tool, { active: true, inkOn: true });
				r.btn.fire("click", { pointerType: ptr });
				expect(r.disarmed).toBe(0);
				expect(r.armed).toBe(0);
				expect(r.putDownFlagAtExec).not.toBe(true);
				expect(consumeMousePutDown()).toBe(false);
			});
		}
	}
});

interface LoudModel {
	saved: { mouseInk: boolean };
	toasts: string[];
	execs: string[];
	loud(id: string): boolean;
}
const loudModel = (savedMouseInk: boolean): LoudModel => {
	const m: LoudModel = {
		saved: { mouseInk: savedMouseInk },
		toasts: [],
		execs: [],
		loud: (id: string): boolean => {
			if (id !== "handwriting:mouse-ink-toggle") return false;
			const on = !mouseInkEnabled();
			setMouseInk(on);
			m.saved.mouseInk = on;
			if (on) markPenSeen();
			m.toasts.push(on ? "Handwriting: pen" : "Handwriting: cursor");
			return true;
		},
	};
	return m;
};

describe("MobileTools: the strip's quiet arm and put-down are for this session", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		setMouseInk(false);
		consumeMousePutDown();
	});
	afterEach(() => setMouseInk(false));

	const rig = (active: boolean, m: LoudModel): { btn: FakeEl; doc: FakeDoc } => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const state = { active };
		const host = fakeHost({
			eraserOn: () => state.active,
			mouseInkOn: () => mouseInkEnabled(),
			exec: (id: string) => {
				m.execs.push(id);
				if (m.loud(id)) return;
				if (id === "handwriting:inline-tool-eraser") {
					consumeMousePutDown();
					state.active = !state.active;
				}
			},
			armMouseInkQuietly: () => armMouseInkQuietly(),
			disarmMouseInkQuietly: () => disarmMouseInkQuietly(),
		});
		new MobileTools(pane as unknown as HTMLElement, host);
		const btn = pane.findByTipLabel("Eraser");
		if (!btn) throw new Error("no Eraser button was built");
		return { btn, doc };
	};

	it("a mouse click on a tool it cannot use arms for the session and saves nothing", () => {
		const m = loudModel(false);
		setMouseInk(m.saved.mouseInk);
		const { btn, doc } = rig(false, m);

		btn.fire("click", { pointerType: "mouse" });
		doc.flushFrames();

		expect(mouseInkEnabled()).toBe(true);
		expect(m.saved.mouseInk).toBe(false);
		expect(m.execs).not.toContain("handwriting:mouse-ink-toggle");
		setMouseInk(m.saved.mouseInk);
		expect(mouseInkEnabled()).toBe(false);
	});

	it("a mouse click putting that tool down releases the session and saves nothing", () => {
		const m = loudModel(true);
		setMouseInk(m.saved.mouseInk);
		const { btn, doc } = rig(true, m);

		btn.fire("click", { pointerType: "mouse" });
		doc.flushFrames();

		expect(mouseInkEnabled()).toBe(false);
		expect(m.saved.mouseInk).toBe(true);
		expect(m.execs).not.toContain("handwriting:mouse-ink-toggle");
		setMouseInk(m.saved.mouseInk);
		expect(mouseInkEnabled()).toBe(true);
	});
});

describe("MobileTools: a mouse click on the ACTIVE nib is for this session", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		setMouseInk(false);
	});
	afterEach(() => setMouseInk(false));

	const rig = (m: LoudModel): { btn: FakeEl; doc: FakeDoc } => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const host = fakeHost({
			activeTool: () => "pen",
			mouseInkOn: () => mouseInkEnabled(),
			exec: (id: string) => {
				m.execs.push(id);
				m.loud(id);
			},
			armMouseInkQuietly: () => armMouseInkQuietly(),
			disarmMouseInkQuietly: () => disarmMouseInkQuietly(),
			toast: (message: string) => m.toasts.push(message),
		});
		new MobileTools(pane as unknown as HTMLElement, host);
		const btn = pane.findByTipLabel("Pen");
		if (!btn) throw new Error("no Pen button was built");
		return { btn, doc };
	};

	it("putting the nib down is session-only and leaves the saved value alone", () => {
		const m = loudModel(true);
		setMouseInk(m.saved.mouseInk);

		const { btn, doc } = rig(m);
		btn.fire("click", { pointerType: "mouse" });
		doc.flushFrames();

		expect(mouseInkEnabled()).toBe(false);
		expect(m.toasts).toEqual(["Handwriting: cursor"]);
		expect(m.saved.mouseInk).toBe(true);
		expect(m.execs).toEqual([]);

		setMouseInk(m.saved.mouseInk);
		expect(mouseInkEnabled()).toBe(true);
	});

	it("picking it back up arms for the session only", () => {
		const m = loudModel(false);
		setMouseInk(m.saved.mouseInk);

		const { btn, doc } = rig(m);
		btn.fire("click", { pointerType: "mouse" });
		doc.flushFrames();

		expect(mouseInkEnabled()).toBe(true);
		expect(m.toasts).toEqual(["Handwriting: pen"]);
		expect(m.saved.mouseInk).toBe(false);
		expect(m.execs).toEqual([]);

		btn.fire("click", { pointerType: "mouse" });
		doc.flushFrames();
		expect(mouseInkEnabled()).toBe(false);
		expect(m.toasts).toEqual(["Handwriting: pen", "Handwriting: cursor"]);
		expect(m.saved.mouseInk).toBe(false);

		setMouseInk(m.saved.mouseInk);
		expect(mouseInkEnabled()).toBe(false);
	});
});

describe("MobileTools: the put-down works on a pen-less device with nothing armed", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		resetPenInkForTest();
		setMouseInk(false);
	});
	afterEach(() => {
		setMouseInk(false);
		clearToolPicked();
	});

	const rig = (over: Partial<MobileToolsHost> = {}) => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const toasts: string[] = [];
		const execs: string[] = [];
		const armed: string[] = [];
		const saidCursor: boolean[] = [];
		const host = fakeHost({
			activeTool: () => "pen",
			mouseInkOn: () => false,
			armMouseInkQuietly: () => armed.push("quiet"),
			disarmMouseInkQuietly: () => releaseMouseInkQuietly(),
			exec: (id: string) => {
				execs.push(id);
				saidCursor.push(consumeMousePutDown());
			},
			toast: (message: string) => toasts.push(message),
			...over,
		});
		new MobileTools(pane as unknown as HTMLElement, host);
		doc.flushFrames();
		return { doc, pane, toasts, execs, armed, saidCursor };
	};

	it("clicking the lit nib puts it down, with mouseInkOn() false throughout", () => {
		markToolPicked();
		const { doc, pane, toasts, execs, armed } = rig();
		const btn = pane.findByTipLabel("Pen");
		if (!btn) throw new Error("no Pen button was built");
		expect(btn.classes.has("is-active")).toBe(true);

		btn.fire("click", { pointerType: "mouse" });
		doc.flushFrames();

		expect(armed).toEqual([]);
		expect(execs).toEqual([]);
		expect(toasts).toEqual(["Handwriting: cursor"]);
		expect(toolPickedHere()).toBe(false);
		expect(btn.classes.has("is-active")).toBe(false);
	});

	it("the eraser's put-down runs too, and the exec's toast is corrected to 'cursor'", () => {
		markToolPicked();
		const { doc, pane, execs, saidCursor, armed } = rig({ eraserOn: () => true });
		const btn = pane.findByTipLabel("Eraser");
		if (!btn) throw new Error("no Eraser button was built");

		btn.fire("click", { pointerType: "mouse" });
		doc.flushFrames();

		expect(execs).toEqual(["handwriting:inline-tool-eraser"]);
		expect(saidCursor).toEqual([true]);
		expect(armed).toEqual([]);
		expect(toolPickedHere()).toBe(false);
	});

	it("at launch the same click picks instead, and the NEXT one puts it down", () => {
		const { doc, pane, toasts, armed } = rig();
		const btn = pane.findByTipLabel("Pen");
		if (!btn) throw new Error("no Pen button was built");
		expect(btn.classes.has("is-active")).toBe(false);

		btn.fire("click", { pointerType: "mouse" });
		doc.flushFrames();
		expect(armed).toEqual(["quiet"]);
		expect(toasts).toEqual(["Handwriting: pen"]);
		expect(toolPickedHere()).toBe(true);

		btn.fire("click", { pointerType: "mouse" });
		doc.flushFrames();
		expect(toasts).toEqual(["Handwriting: pen", "Handwriting: cursor"]);
		expect(toolPickedHere()).toBe(false);
	});
});

describe("MobileTools: a paused tool click resumes that tool", () => {
	beforeEach(() => {
		resetPenInkForTest();
		resetPenToolsForTest();
		markPenHardwareSeen();
	});
	afterEach(() => resetPenInkForTest());
	const tools = [
		["pen", "Pen"], ["highlighter", "Highlighter"], ["eraser", "Eraser"],
		["lasso", "Lasso"], ["space", "Insert space"], ["pan", "Pan"],
	] as const;
	for (const [tool, label] of tools) {
		for (const [pointerType, mousePreference] of [
			["mouse", false], ["mouse", true], ["pen", false],
			["pen", true], ["touch", false], ["touch", true],
		] as const) {
			for (const alreadySelected of [false, true]) {
				it(`${pointerType} selects ${tool} from Keyboard, previously selected=${alreadySelected}, mouse preference=${mousePreference}`, () => {
					const pane = new FakeEl("div", new FakeDoc());
					let selected: string = alreadySelected ? tool : tool === "pen" ? "highlighter" : "pen";
					const rememberedNib = selected === "highlighter" ? "highlighter" : "pen";
					let nib = rememberedNib;
					const focused: boolean[] = [];
					const disarm = vi.fn();
					let mouseOn = mousePreference;
					const arm = vi.fn(() => { mouseOn = true; });
					const exec = (id: string) => {
						if (id === "handwriting:pen-ink-toggle") setPenInk(!penInkEnabled());
						else if (id === "handwriting:inline-tool-pen") penOnOff({
							tool: () => nib, tipMode: () => selected !== "pen" && selected !== "highlighter",
							pickPen: () => { selected = "pen"; nib = "pen"; markToolPicked(); }, afterFlip: () => {},
						});
						else if (id === "handwriting:inline-tool-highlighter") { selected = "highlighter"; nib = "highlighter"; markToolPicked(); }
						else if (id.startsWith("handwriting:inline-tool-")) {
							const target = id.slice("handwriting:inline-tool-".length);
							selected = selected === target ? nib : target;
							markToolPicked();
						}
					};
					const pdf = new PdfInkController(
						pane as unknown as HTMLElement, pane.ownerDocument.defaultView as unknown as Window,
						() => [], () => null, () => [], () => {}, exec, () => {},
					);
					const dispatch = pdf as unknown as { stripExec(id: string): void };
					const host = fakeHost({
						exec: (id) => dispatch.stripExec(id), activeTool: () => nib,
						eraserOn: () => selected === "eraser", lassoOn: () => selected === "lasso",
						spaceOn: () => selected === "space", panOn: () => selected === "pan",
						mouseInkOn: () => mouseOn, armMouseInkQuietly: arm, disarmMouseInkQuietly: disarm,
						setEditorFocus: (on) => { focused.push(on); },
					});
					setPenInk(false);
					const strip = new MobileTools(pane as unknown as HTMLElement, host);
					pane.findByTipLabel(label)!.fire("click", { pointerType });
					expect(penInkEnabled(), "tool click left Keyboard pause enabled").toBe(true);
					expect(selected).toBe(tool);
					expect(focused).toEqual([false]);
					expect(disarm).not.toHaveBeenCalled();
						expect(arm).toHaveBeenCalledTimes(pointerType === "mouse" && !mousePreference ? 1 : 0);
						expect(host.mouseInkOn()).toBe(mousePreference || pointerType === "mouse");
					if (tool !== "pen" && tool !== "highlighter") expect(nib).toBe(rememberedNib);
					pane.findByTipLabel("Keyboard mode (pen input off)")!.fire("click", { pointerType });
					expect(penInkEnabled()).toBe(false);
					expect(selected).toBe(tool);
					strip.destroy();
				});
			}
		}
	}
	it("Undo does not leave Keyboard mode", () => {
		const pane = new FakeEl("div", new FakeDoc());
		const exec = vi.fn();
		setPenInk(false);
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ canUndo: () => true, exec }));
		pane.findByTipLabel("Undo")!.fire("click", { pointerType: "mouse" });
		expect(penInkEnabled()).toBe(false);
		expect(exec).toHaveBeenCalledExactlyOnceWith("editor:undo");
		strip.destroy();
	});
});

describe("MobileTools: the Keyboard button hands the note to the keyboard", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		resetPenInkForTest();
		markPenHardwareSeen();
	});
	afterEach(() => resetPenInkForTest());

	const build = (
		over: Partial<MobileToolsHost> = {}
	): {
		doc: FakeDoc;
		pane: FakeEl;
		strip: MobileTools;
		execed: string[];
		focused: boolean[];
	} => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const execed: string[] = [];
		const focused: boolean[] = [];
		const host = fakeHost({
			exec: (id: string) => {
				execed.push(id);
				if (id === "handwriting:pen-ink-toggle") setPenInk(!penInkEnabled());
			},
			setEditorFocus: (on: boolean) => void focused.push(on),
			...over,
		});
		const strip = new MobileTools(pane as unknown as HTMLElement, host);
		return { doc, pane, strip, execed, focused };
	};

	const row = (pane: FakeEl): string[] => {
		const el = pane.querySelector(".handwriting-mobile-tools-face");
		if (!el) throw new Error("no strip was built");
		return el.children
			.filter(
				(k) =>
					k.classes.has("handwriting-mobile-tools-divider") ||
					k.dataset.tipLabel !== undefined
			)
			.map((k) =>
				k.classes.has("handwriting-mobile-tools-divider") ? "|" : k.dataset.tipLabel ?? ""
			);
	};

	it("unset, sits where the layout has put it since 1.4.24: after Delete selection, before Pan, no line either side", () => {
		const { pane } = build();
		const labels = row(pane);
		const at = labels.indexOf("Keyboard mode (pen input off)");
		expect(at, "the Keyboard button was not built").toBeGreaterThan(-1);
		expect(labels[at - 1]).toBe("Delete selection");
		expect(labels[at + 1]).toBe("Pan");
	});

	it("is dark while the pen inks and lit while the pen is off", () => {
		const { doc, pane, strip } = build();
		const btn = pane.findByTipLabel("Keyboard mode (pen input off)");
		if (!btn) throw new Error("no Keyboard button was built");
		expect(btn.classes.has("is-active")).toBe(false);
		setPenInk(false);
		strip.refreshNow();
		doc.flushFrames();
		expect(btn.classes.has("is-active")).toBe(true);
	});

	it("reads penInksHere from the host, so a surface that keeps inking keeps its light out", () => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const alwaysInks = fakeHost({ penInksHere: () => true });
		const strip = new MobileTools(pane as unknown as HTMLElement, alwaysInks);
		const btn = pane.findByTipLabel("Keyboard mode (pen input off)");
		if (!btn) throw new Error("no Keyboard button was built");

		setPenInk(false);
		strip.refreshNow();
		doc.flushFrames();
		expect(btn.classes.has("is-active")).toBe(false);

		const doc2 = new FakeDoc();
		const pane2 = new FakeEl("div", doc2);
		const neverInks = fakeHost({ penInksHere: () => false });
		const strip2 = new MobileTools(pane2 as unknown as HTMLElement, neverInks);
		const btn2 = pane2.findByTipLabel("Keyboard mode (pen input off)");
		if (!btn2) throw new Error("no Keyboard button was built");

		strip2.refreshNow();
		doc2.flushFrames();
		expect(btn2.classes.has("is-active")).toBe(true);
	});

	it("is built on every strip - the pdf's included - and lit there while the pen is off", () => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const pdfHost = fakeHost({ penInksHere: () => penInkEnabled() });
		const strip = new MobileTools(pane as unknown as HTMLElement, pdfHost);

		const labels = row(pane).filter((l) => l !== "|");
		expect(labels).toContain("Keyboard mode (pen input off)");
		const btn = pane.findByTipLabel("Keyboard mode (pen input off)");
		if (!btn) throw new Error("the pdf strip carries no Keyboard button");
		expect(btn.classes.has("is-active")).toBe(false);

		setPenInk(false);
		strip.refreshNow();
		doc.flushFrames();
		expect(btn.classes.has("is-active"), "the pdf strip's keyboard button stayed dark").toBe(
			true
		);
	});

	it("execs the toggle and takes the keyboard inside the same click", () => {
		const { doc, pane, execed, focused } = build();
		const btn = pane.findByTipLabel("Keyboard mode (pen input off)");
		if (!btn) throw new Error("no Keyboard button was built");

		btn.fire("click", { pointerType: "touch" });
		doc.flushFrames();
		expect(execed).toEqual(["handwriting:pen-ink-toggle"]);
		expect(penInkEnabled()).toBe(false);
		expect(focused).toEqual([true]);
		expect(btn.classes.has("is-active")).toBe(true);

		btn.fire("click", { pointerType: "touch" });
		doc.flushFrames();
		expect(penInkEnabled()).toBe(true);
		expect(focused).toEqual([true, false]);
		expect(btn.classes.has("is-active")).toBe(false);
	});

	it("puts the nib light out while the keyboard has the note, and gives it back on the same nib", () => {
		const { doc, pane } = build();
		const pen = pane.findByTipLabel("Pen");
		const kbd = pane.findByTipLabel("Keyboard mode (pen input off)");
		if (!pen || !kbd) throw new Error("the strip is missing Pen or Keyboard");

		doc.flushFrames();
		expect(pen.classes.has("is-active")).toBe(true);

		kbd.fire("click", { pointerType: "pen" });
		doc.flushFrames();
		expect(penInkEnabled()).toBe(false);
		expect(pen.classes.has("is-active"), "the pen button stayed lit in keyboard mode").toBe(
			false
		);

		kbd.fire("click", { pointerType: "pen" });
		doc.flushFrames();
		expect(penInkEnabled()).toBe(true);
		expect(pen.classes.has("is-active"), "the pen button did not come back").toBe(true);
		expect(kbd.classes.has("is-active")).toBe(false);
	});

	it("gives the HIGHLIGHTER back to a highlighter user, not the pen", () => {
		const { doc, pane } = build({ activeTool: () => "highlighter" });
		const pen = pane.findByTipLabel("Pen");
		const hi = pane.findByTipLabel("Highlighter");
		const kbd = pane.findByTipLabel("Keyboard mode (pen input off)");
		if (!pen || !hi || !kbd) throw new Error("the strip is missing a nib or Keyboard");

		doc.flushFrames();
		expect(hi.classes.has("is-active")).toBe(true);
		expect(pen.classes.has("is-active")).toBe(false);

		kbd.fire("click", { pointerType: "pen" });
		doc.flushFrames();
		expect(hi.classes.has("is-active"), "the highlighter stayed lit in keyboard mode").toBe(
			false
		);
		expect(pen.classes.has("is-active")).toBe(false);

		kbd.fire("click", { pointerType: "pen" });
		doc.flushFrames();
		expect(hi.classes.has("is-active"), "the highlighter did not come back").toBe(true);
		expect(pen.classes.has("is-active"), "the pen was lit for a highlighter user").toBe(false);
	});

	it("puts the keyboard on the collapsed pill, and the nib goes dark under it", () => {
		markPenHardwareSeen();
		const { doc, pane, strip } = build();
		const pill = pane.querySelector(".handwriting-pen-pill");
		const pen = pane.findByTipLabel("Pen");
		if (!pill || !pen) throw new Error("no pen pill or Pen button was built");
		expect(pill.dataset.icon).toBe("pen");
		expect(pen.classes.has("is-active")).toBe(true);

		setPenInk(false);
		strip.refreshNow();
		doc.flushFrames();
		expect(pill.dataset.icon).toBe("keyboard");
		expect(pill.dataset.tipLabel).toBe("Pen off");
		expect(pill.querySelector(".handwriting-sr-only")?.textContent).toBe("Pen off");
		expect(pen.classes.has("is-active"), "the pill said Pen off over a lit nib").toBe(false);

		setPenInk(true);
		strip.refreshNow();
		doc.flushFrames();
		expect(pill.dataset.icon).toBe("pen");
		expect(pill.dataset.tipLabel).toBe("Pen tools");
		expect(pen.classes.has("is-active")).toBe(true);
	});
});

describe("MobileTools: keyboard mode pauses and resumes a pen-less device's mouse ink", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		resetPenInkForTest();
	});
	afterEach(() => resetPenInkForTest());

	const mouseDraws = (): boolean =>
		mouseActsAsPen("mouse", toolIsLit(penInkEnabled()), deviceHasNeverSeenAPen());

	it("keeps the derived grant riding the pick, exactly as it did before the light changed", () => {
		expect(deviceHasNeverSeenAPen()).toBe(true);

		expect(mouseDraws()).toBe(false);

		markToolPicked();
		expect(mouseDraws()).toBe(true);

		setPenInk(false);
		expect(mouseDraws()).toBe(false);
		expect(toolPickedHere()).toBe(false);

		setPenInk(true);
		expect(mouseDraws()).toBe(false);
		markToolPicked();
		expect(mouseDraws()).toBe(true);
	});

	it("pauses the armed mouse nib in Keyboard mode while preserving its stored arm", () => {
		const host = fakeHost({ activeTool: () => "pen", mouseInkOn: () => true });
		expect(nibIsLit(host, "pen")).toBe(true);
		setPenInk(false);
		expect(nibIsLit(host, "pen"), "keyboard mode must pause an armed mouse's nib").toBe(false);
		expect(host.mouseInkOn()).toBe(true);
	});
});

describe("MobileTools: the selection group dims rather than hides", () => {
	beforeEach(() => resetPenToolsForTest());

	const build = (over: Partial<MobileToolsHost>): { pane: FakeEl; strip: MobileTools } => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost(over));
		return { pane, strip };
	};

	const dividerBefore = (pane: FakeEl, label: string): FakeEl => {
		const el = pane.querySelector(".handwriting-mobile-tools-face");
		if (!el) throw new Error("no strip was built");
		const at = el.children.findIndex((k) => k.dataset.tipLabel === label);
		if (at < 1) throw new Error(`no ${label} button, or nothing before it`);
		const divider = el.children[at - 1];
		if (!divider || !divider.classes.has("handwriting-mobile-tools-divider")) {
			throw new Error(`element before ${label} is not the group's divider`);
		}
		return divider;
	};

	it("dims Delete, Copy and Paste with no selection and nothing to paste - present, not hidden, same as Undo", () => {
		const { pane } = build({ hasInkSelection: () => false, canPasteInk: () => false });
		const del = pane.findByTipLabel("Delete selection");
		const copy = pane.findByTipLabel("Lasso: copy selection");
		const paste = pane.findByTipLabel("Lasso: paste");
		const undo = pane.findByTipLabel("Undo");
		if (!del || !copy || !paste || !undo) {
			throw new Error("the selection group or Undo was not built");
		}
		for (const btn of [del, copy, paste]) {
			expect(btn.hidden).toBe(false);
			expect(btn.classes.has("is-disabled")).toBe(true);
			expect(btn.getAttribute("aria-disabled")).toBe("true");
		}
		expect(dividerBefore(pane, "Undo").hidden).toBe(false);

		expect(undo.hidden).toBe(false);
		expect(undo.classes.has("is-disabled")).toBe(true);
		expect(undo.getAttribute("aria-disabled")).toBe("true");
	});

	it("undims Delete and Copy once ink is selected - Paste stays dimmed, nothing hides", () => {
		const { pane } = build({ hasInkSelection: () => true, canPasteInk: () => false });
		const del = pane.findByTipLabel("Delete selection");
		const copy = pane.findByTipLabel("Lasso: copy selection");
		const paste = pane.findByTipLabel("Lasso: paste");
		if (!del || !copy || !paste) throw new Error("the selection group was not built");
		expect(del.hidden).toBe(false);
		expect(copy.hidden).toBe(false);
		expect(paste.hidden).toBe(false);
		expect(del.classes.has("is-disabled")).toBe(false);
		expect(copy.classes.has("is-disabled")).toBe(false);
		expect(paste.classes.has("is-disabled")).toBe(true);
		expect(dividerBefore(pane, "Undo").hidden).toBe(false);
	});

	it("undims Paste with a full ink clipboard alone - Delete and Copy stay dimmed, nothing hides", () => {
		const { pane } = build({ hasInkSelection: () => false, canPasteInk: () => true });
		const del = pane.findByTipLabel("Delete selection");
		const copy = pane.findByTipLabel("Lasso: copy selection");
		const paste = pane.findByTipLabel("Lasso: paste");
		if (!del || !copy || !paste) throw new Error("the selection group was not built");
		expect(del.hidden).toBe(false);
		expect(copy.hidden).toBe(false);
		expect(paste.hidden).toBe(false);
		expect(del.classes.has("is-disabled")).toBe(true);
		expect(copy.classes.has("is-disabled")).toBe(true);
		expect(paste.classes.has("is-disabled")).toBe(false);
		expect(dividerBefore(pane, "Undo").hidden).toBe(false);
	});
});

function hiddenToolOverrideBody(sheet: string): string | null {
	const rule = /\.handwriting-mobile-tool\[hidden\]\s*\{([^}]*)\}/;
	return codeOnly(sheet).match(rule)?.[1] ?? null;
}

describe("styles.css - the [hidden] override, kept for any future el.hidden use", () => {
	it("`.handwriting-mobile-tool[hidden]` forces display:none, outranking the button's own display:flex", () => {
		const body = hiddenToolOverrideBody(css);
		expect(body, "[hidden] override present in the cascade, not merely in the file").not.toBeNull();
		expect(body!).toMatch(/display:\s*none\s*;/);
	});
});

describe("the hidden-override reader matches the cascade, not the document", () => {
	const RULE = ".handwriting-mobile-tool[hidden] {\n\tdisplay: none !important;\n}\n";

	it("finds the rule when it is really there", () => {
		expect(hiddenToolOverrideBody(RULE)).toMatch(/display:\s*none\s*!important/);
	});

	it("does NOT accept a commented-out copy of the rule", () => {
		expect(hiddenToolOverrideBody(`/*\n${RULE}*/\n`)).toBeNull();
	});

	it("does NOT accept the rule spelled out inside prose that explains it", () => {
		const prose =
			"/*\n * The override reads\n * .handwriting-mobile-tool[hidden] { display: none !important; }\n" +
			" * so an author display rule never outranks a hidden button again.\n */\n";
		expect(hiddenToolOverrideBody(prose)).toBeNull();
	});
});


describe("MobileTools: colour lives in the nib pops and on the nib icons", () => {
	beforeEach(() => resetPenToolsForTest());

	const PENS = [
		{ name: "black", hex: "#101010" },
		{ name: "red", hex: "#dd2222" },
	];
	const HIGHLIGHTS = [
		{ name: "yellow", hex: "#ffee55" },
		{ name: "green", hex: "#66dd66" },
	];

	const build = (
		over: Partial<MobileToolsHost> = {}
	): { doc: FakeDoc; pane: FakeEl; strip: MobileTools; picked: string[] } => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const picked: string[] = [];
		const host = fakeHost({
			toolColor: (tool: string) => (tool === "highlighter" ? "#ffee55" : "#dd2222"),
			paletteFor: (tool: string) => (tool === "highlighter" ? HIGHLIGHTS : PENS),
			pickColor: (name: string, hex: string) => void picked.push(`${name} ${hex}`),
			...over,
		});
		const strip = new MobileTools(pane as unknown as HTMLElement, host);
		return { doc, pane, strip, picked };
	};

	const labels = (pane: FakeEl): string[] => {
		const el = pane.querySelector(".handwriting-mobile-tools");
		if (!el) throw new Error("no strip was built");
		const out: string[] = [];
		const walk = (node: FakeEl): void => {
			for (const kid of node.children) {
				if (kid.dataset.tipLabel !== undefined) out.push(kid.dataset.tipLabel);
				walk(kid);
			}
		};
		walk(el);
		return out;
	};

	it("builds no Ink color button at all - not dimmed, absent", () => {
		const { pane } = build();
		expect(labels(pane)).not.toContain("Ink color");
		expect(labels(pane).some((l) => l.startsWith("Ink color"))).toBe(false);
		expect(pane.findByTipLabel("Pen: red")).not.toBeNull();
		expect(pane.findByTipLabel("Highlighter: yellow")).not.toBeNull();
	});

	it("paints each nib with its OWN ink, including the one that is not active", () => {
		const { pane } = build({ activeTool: () => "pen" });
		const pen = pane.findByTipLabel("Pen: red");
		const hl = pane.findByTipLabel("Highlighter: yellow");
		if (!pen || !hl) throw new Error("a nib button was not built");
		expect(pen.style.color).toBe("color-mix(in srgb, #dd2222 70%, var(--text-normal))");
		expect(hl.style.color).toBe("color-mix(in srgb, #ffee55 70%, var(--text-normal))");
	});

	it("ITEM 140: a black pen's icon is blended toward the theme's text colour, not painted flat black", () => {
		const { pane } = build({ toolColor: () => "#000000" });
		const pen = pane.findByTipLabel("Pen");
		if (!pen) throw new Error("no Pen button was built");
		expect(pen.style.color).toContain("#000000");
		expect(pen.style.color).toContain("var(--text-normal)");
		expect(pen.style.color, "painted with the flat, unblended hex").not.toBe("#000000");
	});

	it("names the colour beside the tool in the tooltip, so a hover can say it", () => {
		const { pane } = build();
		const pen = pane.findByTipLabel("Pen: red");
		if (!pen) throw new Error("no Pen button was built");
		expect(pen.querySelector(".handwriting-sr-only")?.textContent).toBe("Pen: red");
		const other = build({ toolColor: () => "#123456" });
		expect(other.pane.findByTipLabel("Pen")).not.toBeNull();
	});

	const openPopColors = (
		nib: "pen" | "highlighter"
	): { row: FakeEl; pop: FakeEl; picked: string[] } => {
		const { doc, pane, picked } = build({ activeTool: () => nib });
		const label = nib === "pen" ? "Pen: red" : "Highlighter: yellow";
		const btn = pane.findByTipLabel(label);
		if (!btn) throw new Error(`no ${nib} button was built`);
		btn.fire("click", { pointerType: "touch" });
		doc.flushFrames();
		const strip = pane.querySelector(".handwriting-mobile-tools");
		if (!strip) throw new Error("no strip was built");
		const rows: FakeEl[] = [];
		const walk = (node: FakeEl): void => {
			for (const kid of node.children) {
				if (kid.classes.has("handwriting-pop-colors")) rows.push(kid);
				walk(kid);
			}
		};
		walk(strip);
		expect(rows.length).toBe(2);
		const filled = rows.filter((r) => r.children.length > 0);
		expect(filled.length, "exactly one nib's swatches are built at a time").toBe(1);
		const row = filled[0]!;
		const pop = strip.children.find(
			(k) => k.classes.has("handwriting-slider-pop") && k.contains(row)
		);
		if (!pop) throw new Error("the swatch row was not built inside a pop");
		return { row, pop, picked };
	};

	it("gives the pen's pop the PEN's palette, current colour ringed", () => {
		const { row } = openPopColors("pen");
		expect(row.children.map((s) => s.getAttribute("aria-label"))).toEqual(["black", "red"]);
		expect(row.children.map((s) => s.style.backgroundColor)).toEqual(["#101010", "#dd2222"]);
		expect(row.children.map((s) => s.classes.has("is-current"))).toEqual([false, true]);
	});

	it("gives the highlighter's pop its OWN palette, not the pen's", () => {
		const { row } = openPopColors("highlighter");
		expect(row.children.map((s) => s.getAttribute("aria-label"))).toEqual(["yellow", "green"]);
		expect(row.children.map((s) => s.classes.has("is-current"))).toEqual([true, false]);
	});

	it("applies a tapped swatch and leaves the pop open with the size slider in it", () => {
		const { row, pop, picked } = openPopColors("pen");
		const black = row.children[0]!;
		black.fire("click", { pointerType: "touch" });
		expect(picked).toEqual(["black #101010"]);
		expect(pop.classes.has("is-showing")).toBe(true);
		expect(pop.querySelector("input")).not.toBeNull();
	});
});

describe("ink-color-cycle survives the strip button that used to exec it", () => {
	it("is still registered, and still unconditionally", () => {
		const src = codeOnly([mainSrc, commandsSrc].join("\n"));
		const at = src.indexOf(`id: "ink-color-cycle"`);
		expect(at, "ink-color-cycle is no longer registered in main.ts").toBeGreaterThan(-1);
		const next = src.indexOf("this.addCommand({", at);
		const block = next === -1 ? src.slice(at) : src.slice(at, next);
		expect(block).toContain("callback:");
		expect(block).not.toContain("checkCallback");
	});

	it("is no longer a button on the strip", () => {
		expect(codeOnly(stripSrc)).not.toContain("handwriting:ink-color-cycle");
		expect(codeOnly(buttonsSrc)).not.toContain("handwriting:ink-color-cycle");
	});
});

describe("MobileTools: Pan is built on every device, touchscreen or not", () => {
	beforeEach(() => resetPenToolsForTest());

	const stripFor = (hasTouch: boolean): FakeEl => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		new MobileTools(pane as unknown as HTMLElement, fakeHost({ hasTouch: () => hasTouch }));
		return pane;
	};

	it("builds it on a mouse-only device", () => {
		expect(stripFor(false).findByTipLabel("Pan")).not.toBeNull();
	});

	it("builds it on a touch device too - the fold, not the device, decides", () => {
		const pane = stripFor(true);
		expect(pane.findByTipLabel("Pan")).not.toBeNull();
		expect(pane.findByTipLabel("Insert space")).not.toBeNull();
		expect(pane.findByTipLabel("Eraser")).not.toBeNull();
	});

	it("ignores the host's touch answer entirely, before and after a refresh", () => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const touch = { now: false };
		const strip = new MobileTools(
			pane as unknown as HTMLElement,
			fakeHost({ hasTouch: () => touch.now })
		);
		expect(pane.findByTipLabel("Pan")).not.toBeNull();
		touch.now = true;
		strip.refreshNow();
		doc.flushFrames();
		expect(pane.findByTipLabel("Pan")).not.toBeNull();
	});
});

describe("deviceHasTouch reads the device, not the app", () => {
	afterEach(() => setHasTouchForTest(null));

	it("answers the seam when one is set, in both directions", () => {
		setHasTouchForTest(true);
		expect(deviceHasTouch()).toBe(true);
		setHasTouchForTest(false);
		expect(deviceHasTouch()).toBe(false);
	});

	it("falls back to asking the device when the seam is cleared", () => {
		setHasTouchForTest(true);
		setHasTouchForTest(null);
		expect(deviceHasTouch()).toBe(false);
	});

	it("is written against maxTouchPoints, never Platform.isMobile", () => {
		const src = codeOnly(deviceSrc);
		expect(src).toContain("maxTouchPoints");
		expect(src).not.toContain("Platform");
		expect(src).not.toContain("isMobile");
	});
});

describe("MobileTools: the Keyboard button waits for a pen to have been here", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		resetPenInkForTest();
	});
	afterEach(() => resetPenInkForTest());

	const KEYBOARD_TIP = "Keyboard mode (pen input off)";

	const stripOn = (pane: FakeEl, doc: FakeDoc): MobileTools =>
		new MobileTools(pane as unknown as HTMLElement, fakeHost());

	it("is absent on a machine that has never seen a pen", () => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		stripOn(pane, doc);
		expect(pane.findByTipLabel(KEYBOARD_TIP)).toBeNull();
		const strip = pane.querySelector(".handwriting-mobile-tools");
		expect(strip?.findByTipLabel(KEYBOARD_TIP) ?? null).toBeNull();
	});

	it("stays absent after markPenSeen alone - the flag the brief asked for", () => {
		markPenSeen();
		expect(penSeenThisSession()).toBe(true);
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		stripOn(pane, doc);
		expect(pane.findByTipLabel(KEYBOARD_TIP)).toBeNull();
	});

	it("is built once real pen hardware has been seen", () => {
		markPenHardwareSeen();
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		stripOn(pane, doc);
		expect(pane.findByTipLabel(KEYBOARD_TIP)).not.toBeNull();
	});

	it("is built on the first strip after a restore, with no pen contact at all", () => {
		restorePenHardwareEverSeen();
		expect(penHardwareEverSeen(), "the restore set the latch").toBe(true);
		expect(penHardwareSeen(), "a restore is not a pen in the room").toBe(false);
		expect(penSeenThisSession(), "a restore does not raise the strip by itself").toBe(false);

		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const strip = stripOn(pane, doc);
		expect(pane.findByTipLabel(KEYBOARD_TIP)).not.toBeNull();
		expect(strip.stale(), "the first strip of the session is already correct").toBe(false);
	});

	it("survives a mouse-ink-off that clears the present-tense flag", () => {
		markPenHardwareSeen();
		clearPenHardwareSeen();
		expect(penHardwareSeen(), "the present-tense flag really did go false").toBe(false);
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		stripOn(pane, doc);
		expect(pane.findByTipLabel(KEYBOARD_TIP)).not.toBeNull();
	});

	it("reports itself stale on the first pen contact, so a surface can rebuild it", () => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const strip = stripOn(pane, doc);
		expect(strip.stale(), "a fresh strip matches the device it was built for").toBe(false);
		markPenHardwareSeen();
		expect(strip.stale(), "the latch moved under a strip that cannot repaint it away").toBe(
			true
		);
		strip.refreshNow();
		doc.flushFrames();
		expect(pane.findByTipLabel(KEYBOARD_TIP)).toBeNull();
		strip.destroy();
		const rebuilt = new FakeEl("div", doc);
		stripOn(rebuilt, doc);
		expect(rebuilt.findByTipLabel(KEYBOARD_TIP)).not.toBeNull();
	});

	it("stays put once the latch is set - a second contact rebuilds nothing", () => {
		markPenHardwareSeen();
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const strip = stripOn(pane, doc);
		expect(strip.stale()).toBe(false);
		markPenHardwareSeen();
		clearPenHardwareSeen();
		markPenHardwareSeen();
		expect(strip.stale()).toBe(false);
	});

	it("is independent of the touchscreen rule", () => {
		markPenHardwareSeen();
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		new MobileTools(pane as unknown as HTMLElement, fakeHost({ hasTouch: () => true }));
		expect(pane.findByTipLabel(KEYBOARD_TIP)).not.toBeNull();
		expect(pane.findByTipLabel("Pan")).not.toBeNull();
	});
});

describe("penHardwareEverSeen: the third flag, and how it differs", () => {
	beforeEach(() => resetPenToolsForTest());

	it("starts false and is not set by markPenSeen", () => {
		expect(penHardwareEverSeen()).toBe(false);
		markPenSeen();
		expect(penSeenThisSession()).toBe(true);
		expect(penHardwareEverSeen()).toBe(false);
	});

	it("is set by real pen hardware, alongside the present-tense flag", () => {
		markPenHardwareSeen();
		expect(penHardwareSeen()).toBe(true);
		expect(penHardwareEverSeen()).toBe(true);
	});

	it("is NOT cleared by clearPenHardwareSeen, which its neighbour is", () => {
		markPenHardwareSeen();
		clearPenHardwareSeen();
		expect(penHardwareSeen()).toBe(false);
		expect(penHardwareEverSeen()).toBe(true);
	});

	it("is NOT cleared by a quiet mouse-ink release either", () => {
		markPenHardwareSeen();
		releaseMouseInkQuietly();
		expect(penHardwareSeen()).toBe(false);
		expect(penHardwareEverSeen()).toBe(true);
	});

	it("is cleared by the test reset, which is the only thing that clears it", () => {
		markPenHardwareSeen();
		resetPenToolsForTest();
		expect(penHardwareEverSeen()).toBe(false);
	});
});

describe("MobileTools: the More chevron", () => {
	beforeEach(() => resetPenToolsForTest());

	const build = (): { doc: FakeDoc; pane: FakeEl; strip: FakeEl } => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		new MobileTools(pane as unknown as HTMLElement, fakeHost());
		const strip = pane.querySelector(".handwriting-mobile-tools");
		if (!strip) throw new Error("no strip was built");
		return { doc, pane, strip };
	};

	it("builds the chevron and the second row, both idle, on every strip", () => {
		const { pane, strip } = build();
		expect(pane.findByTipLabel("More tools")).not.toBeNull();
		expect(strip.querySelector(".handwriting-mobile-tools-more")).not.toBeNull();
		expect(strip.classes.has("is-more-needed")).toBe(false);
		expect(strip.classes.has("is-more-open")).toBe(false);
	});

	it("sits AFTER every tool button, so nothing shifts under it", () => {
		const { strip } = build();
		const face = strip.querySelector(".handwriting-mobile-tools-face");
		if (!face) throw new Error("no strip face was built");
		const named = face.children.filter((k) => k.dataset.tipLabel !== undefined);
		expect(named[named.length - 1]?.dataset.tipLabel).toBe("More tools");
	});

	it("opens and closes on a press, flipping the chevron with it", () => {
		const { pane, strip } = build();
		const more = pane.findByTipLabel("More tools");
		if (!more) throw new Error("no More button was built");
		more.fire("click", { pointerType: "touch" });
		expect(strip.classes.has("is-more-open")).toBe(true);
		more.fire("click", { pointerType: "touch" });
		expect(strip.classes.has("is-more-open")).toBe(false);
	});

	it("closes when a tool is picked - the row is a menu, not a drawer", () => {
		const { doc, pane, strip } = build();
		const more = pane.findByTipLabel("More tools");
		const eraser = pane.findByTipLabel("Eraser");
		if (!more || !eraser) throw new Error("the strip was not built");
		more.fire("click", { pointerType: "touch" });
		expect(strip.classes.has("is-more-open")).toBe(true);
		eraser.fire("click", { pointerType: "touch" });
		doc.flushFrames();
		expect(strip.classes.has("is-more-open")).toBe(false);
	});

	it("closes on a tap outside the strip", () => {
		const { doc, pane, strip } = build();
		const more = pane.findByTipLabel("More tools");
		if (!more) throw new Error("no More button was built");
		more.fire("click", { pointerType: "touch" });
		expect(strip.classes.has("is-more-open")).toBe(true);
		doc.fire("pointerdown", { target: new FakeEl("div", doc) });
		expect(strip.classes.has("is-more-open")).toBe(false);
	});

	it("closes when the strip collapses to its pill", () => {
		const { doc, pane, strip } = build();
		const more = pane.findByTipLabel("More tools");
		const collapse = pane.findByTipLabel("Collapse pen tools");
		if (!more || !collapse) throw new Error("the strip was not built");
		more.fire("click", { pointerType: "touch" });
		collapse.fire("click", { pointerType: "touch" });
		doc.flushFrames();
		expect(strip.classes.has("is-more-open")).toBe(false);
		const pill = pane.querySelector(".handwriting-pen-pill");
		pill?.fire("click", { pointerType: "touch" });
	});
});

describe("styles.css - the folded row is invisible until it is needed", () => {
	const body = (selector: string): string | null => {
		const sheet = codeOnly(css);
		let from = 0;
		for (;;) {
			const at = sheet.indexOf(selector, from);
			if (at === -1) return null;
			const rest = sheet.slice(at + selector.length);
			const open = rest.match(/^\s*\{/);
			if (open) {
				const close = rest.indexOf("}");
				return close === -1 ? null : rest.slice(open[0].length, close);
			}
			from = at + 1;
		}
	};

	it("hides the chevron until a real measurement says the row overflowed", () => {
		expect(body(".handwriting-tools-more")).toMatch(/display:\s*none/);
		expect(
			body(".handwriting-mobile-tools.is-more-needed .handwriting-tools-more")
		).toMatch(/display:\s*flex/);
	});

	it("hides the second row until the chevron opens it, and makes it a ROW", () => {
		const shut = body(".handwriting-mobile-tools-more");
		expect(shut, "the second row's own rule is in the cascade").not.toBeNull();
		expect(shut!).toMatch(/display:\s*none/);
		expect(shut!).toMatch(/width:\s*100%/);
		expect(
			body(".handwriting-mobile-tools.is-more-open .handwriting-mobile-tools-more")
		).toMatch(/display:\s*flex/);
	});

	it("keeps flex-wrap on the strip as the failsafe under the fold", () => {
		expect(body(".handwriting-mobile-tools-face")).toMatch(/flex-wrap:\s*wrap/);
	});

	it("finds no rule for a selector that is not in the sheet", () => {
		expect(body(".handwriting-tools-more-that-does-not-exist")).toBeNull();
	});
});

describe("MobileTools: the quick-pen row inside a nib's pop", () => {
	beforeEach(() => resetPenToolsForTest());

	const PENS = [
		{ name: "black", hex: "#101010" },
		{ name: "red", hex: "#dd2222" },
	];
	const HIGHLIGHTS = [{ name: "yellow", hex: "#ffee55" }];
	const penPreset = (hex: string, size: number): InkPreset => ({
		tool: "pen",
		hex,
		name: "starred",
		size,
	});

	const openPop = (
		nib: "pen" | "highlighter",
		over: Partial<MobileToolsHost> = {}
	): {
		doc: FakeDoc;
		row: FakeEl;
		pop: FakeEl;
		applied: number[];
		forgotten: number[];
		starred: string[];
	} => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const applied: number[] = [];
		const forgotten: number[] = [];
		const starred: string[] = [];
		const host = fakeHost({
			activeTool: () => nib,
			toolColor: (tool: string) => (tool === "highlighter" ? "#ffee55" : "#dd2222"),
			paletteFor: (tool: string) => (tool === "highlighter" ? HIGHLIGHTS : PENS),
			applyPreset: (_tool: string, index: number) => void applied.push(index),
			forgetPreset: (_tool: string, index: number) => void forgotten.push(index),
			starPreset: (tool: string) => void starred.push(tool),
			...over,
		});
		const strip = new MobileTools(pane as unknown as HTMLElement, host);
		const label = nib === "pen" ? "Pen: red" : "Highlighter: yellow";
		const btn = pane.findByTipLabel(label);
		if (!btn) throw new Error(`no ${nib} button was built`);
		btn.fire("click", { pointerType: "touch" });
		doc.flushFrames();
		const stripEl = pane.querySelector(".handwriting-mobile-tools");
		if (!stripEl) throw new Error("no strip was built");
		const pop = stripEl.children.find(
			(k) =>
				k.classes.has("handwriting-slider-pop") &&
				k.classes.has("is-showing") &&
				k.querySelector(".handwriting-pop-presets") !== null
		);
		if (!pop) throw new Error("no nib pop was showing");
		const row = pop.querySelector(".handwriting-pop-presets");
		if (!row) throw new Error("the pop has no preset row");
		return { doc, row, pop, applied, forgotten, starred };
	};

	const chips = (row: FakeEl): FakeEl[] =>
		row.children.filter((c) => c.classes.has("handwriting-preset-chip"));

	it("puts the row ABOVE the swatches inside the same pop", () => {
		const { pop } = openPop("pen");
		const at = (cls: string): number => pop.children.findIndex((k) => k.classes.has(cls));
		expect(at("handwriting-pop-presets")).toBeGreaterThanOrEqual(0);
		expect(at("handwriting-pop-colors")).toBeGreaterThan(at("handwriting-pop-presets"));
		const slider = pop.children.findIndex((k) => k.tag === "input");
		expect(slider).toBeGreaterThanOrEqual(0);
		expect(at("handwriting-pop-presets")).toBeGreaterThan(slider);
	});

	it("shows a star and no chips for a tool nobody has starred", () => {
		const { row } = openPop("pen");
		expect(chips(row)).toHaveLength(0);
		expect(row.children.filter((c) => c.classes.has("handwriting-preset-star"))).toHaveLength(1);
	});

	it("draws one chip per preset, in the preset's colour, at its own width", () => {
		const { row } = openPop("pen", {
			presetsFor: () => [penPreset("#dd2222", 1.8), penPreset("#101010", 0.6)],
		});
		const dots = chips(row).map((c) => c.children[0]!);
		expect(dots.map((d) => d.style.backgroundColor)).toEqual(["#dd2222", "#101010"]);
		expect(parseFloat(dots[0]!.style.width!)).toBeGreaterThan(parseFloat(dots[1]!.style.width!));
		expect(chips(row).map((c) => c.classes.has("is-current"))).toEqual([false, false]);
	});

	it("rings the chip the nib is actually wearing", () => {
		const { row } = openPop("pen", {
			inkSizeMult: () => 1.8,
			presetsFor: () => [penPreset("#dd2222", 1.8), penPreset("#101010", 1.8)],
		});
		expect(chips(row).map((c) => c.classes.has("is-current"))).toEqual([true, false]);
	});

	it("gives the highlighter's pop its OWN row, asked for by tool", () => {
		const asked: string[] = [];
		const { row } = openPop("highlighter", {
			presetsFor: (tool: string) => {
				asked.push(tool);
				return tool === "highlighter" ? [] : [penPreset("#dd2222", 1)];
			},
		});
		expect(asked).toContain("highlighter");
		expect(chips(row)).toHaveLength(0);
	});

	it("tapping a chip applies that slot and closes the pop", () => {
		const { doc, row, pop, applied } = openPop("pen", {
			presetsFor: () => [penPreset("#dd2222", 1.8), penPreset("#101010", 0.6)],
		});
		chips(row)[1]!.fire("click");
		doc.flushFrames();
		expect(applied).toEqual([1]);
		expect(pop.classes.has("is-showing")).toBe(false);
	});

	it("right-clicking a chip forgets that slot and never applies it", () => {
		const { row, forgotten, applied } = openPop("pen", {
			presetsFor: () => [penPreset("#dd2222", 1.8)],
		});
		chips(row)[0]!.fire("contextmenu");
		expect(forgotten).toEqual([0]);
		expect(applied).toEqual([]);
	});

	it("the star saves the pair in hand and leaves the pop open to show it", () => {
		const { doc, row, pop, starred } = openPop("pen");
		const star = row.children.find((c) => c.classes.has("handwriting-preset-star"));
		if (!star) throw new Error("no star chip was built");
		star.fire("click");
		doc.flushFrames();
		expect(starred).toEqual(["pen"]);
		expect(pop.classes.has("is-showing")).toBe(true);
	});

	it("says the star will replace when all four slots are full", () => {
		const full = Array.from({ length: 4 }, () => penPreset("#dd2222", 1));
		const { row } = openPop("pen", { presetsFor: () => full });
		const star = row.children.find((c) => c.classes.has("handwriting-preset-star"));
		expect(star?.dataset.tipLabel ?? star?.getAttribute("aria-label")).toContain("replacing");
	});
});

describe("normalizeFoldOrder: a saved order made safe", () => {
	it("keeps a good order exactly as given", () => {
		const mine = [...DEFAULT_FOLD_ORDER].reverse();
		expect(normalizeFoldOrder(mine)).toEqual(mine);
	});

	const PEN_ONLY = "handwriting:pen-only-toggle";

	it("drops an id this build does not know", () => {
		const got = normalizeFoldOrder(["handwriting:from-the-future", "editor:redo"]);
		expect(got).not.toContain("handwriting:from-the-future");
		expect(got.slice(0, 2)).toEqual([PEN_ONLY, "editor:redo"]);
	});

	it("drops a duplicate, keeping the first", () => {
		const got = normalizeFoldOrder(["editor:redo", "editor:redo"]);
		expect(got.filter((id) => id === "editor:redo")).toHaveLength(1);
		expect(got.slice(0, 2)).toEqual([PEN_ONLY, "editor:redo"]);
	});

	it("puts a missing pen only first and appends every other missing id, in default order", () => {
		const got = normalizeFoldOrder(["handwriting:inline-tool-space"]);
		expect(got.slice(0, 2)).toEqual([PEN_ONLY, "handwriting:inline-tool-space"]);
		expect([...got].sort()).toEqual([...DEFAULT_FOLD_ORDER].sort());
		const rest = got.slice(2);
		const expectedRest = DEFAULT_FOLD_ORDER.filter(
			(id) => id !== "handwriting:inline-tool-space" && id !== PEN_ONLY
		);
		expect(rest).toEqual(expectedRest);
	});

	it("drops an id that is not allowed to fold at all", () => {
		const got = normalizeFoldOrder(["handwriting:inline-tool-pen", "editor:redo"]);
		expect(got).not.toContain("handwriting:inline-tool-pen");
		expect(got).toEqual([PEN_ONLY, "editor:redo", ...DEFAULT_FOLD_ORDER.filter((id) => id !== "editor:redo" && id !== PEN_ONLY)]);
	});

	it("answers the default for anything that is not a usable array", () => {
		for (const junk of [null, undefined, 42, "editor:redo", {}, [1, 2, 3], [null]]) {
			expect(normalizeFoldOrder(junk)).toEqual([...DEFAULT_FOLD_ORDER]);
		}
	});
});

describe("main.ts reads the fold order off disk and applies it", () => {
	const src = codeOnly([mainSrc, commandsSrc].join("\n")).replace(/\r\n/g, "\n");
	const settingsCode = codeOnly(settingsSrc).replace(/\r\n/g, "\n");
	const applyCode = codeOnly(applySrc).replace(/\r\n/g, "\n");
	const onloadCode = codeOnly(onloadSrc).replace(/\r\n/g, "\n");

	const onlyIndexOf = (needle: string, what: string, text = src, file = "main.ts"): number => {
		const at = text.indexOf(needle);
		expect(at, `${what} is not in ${file} any more: ${needle}`).toBeGreaterThan(-1);
		expect(text.indexOf(needle, at + 1), `${what} is no longer unique in ${file}`).toBe(-1);
		return at;
	};
	const inSettings = (needle: string, what: string): number => onlyIndexOf(needle, what, settingsCode, "PluginSettings.ts");

	it("normalises the saved field rather than trusting it", () => {
		inSettings("stripFoldOrder: normalizeFoldOrder(raw?.stripFoldOrder),", "the fold-order normalise");
	});

	it("registers the placement writer inside loadSettings, and it saves", () => {
		const hook = inSettings("setPersistToolbarCorner((corner) => {", "the placement write hook");
		const load = inSettings("async function loadSettings(this: HandwritingPlugin): Promise<void> {", "loadSettings");
		const next = inSettings("function settingsFrom(", "settingsFrom, after loadSettings");
		expect(hook, "the hook must be registered inside loadSettings").toBeGreaterThan(load);
		expect(hook, "the hook must be registered inside loadSettings").toBeLessThan(next);

		const end = settingsCode.indexOf("});", hook);
		expect(end, "the hook body has no end in PluginSettings.ts any more").toBeGreaterThan(hook);
		const body = settingsCode.slice(hook, end);
		expect(body).toContain("this.settings.toolbarCorner = corner;");
		expect(body, "a placement that is not saved does not survive a restart").toContain(
			"runDetached(this.persistSettings()"
		);
	});

	it("applies it inside loadSettings, after the normalise", () => {
		const normalise = inSettings(
			"stripFoldOrder: normalizeFoldOrder(raw?.stripFoldOrder),",
			"the fold-order normalise"
		);
		const apply = inSettings("setStripFoldOrder(this.settings.stripFoldOrder);", "the fold-order setter call");

		expect(normalise, "the setter must read a normalised order").toBeLessThan(apply);

		const slice = settingsCode.slice(normalise, apply);
		expect(slice.length, "the bounded slice collapsed to nothing").toBeGreaterThan(100);
		expect(slice).toContain("setToolbarCorner(this.settings.toolbarCorner);");
	});

	it("awaits loadSettings before registering the surface that builds strips", () => {
		const load = onlyIndexOf("await this.loadSettings();", "the settings load");
		const views = onlyIndexOf("this.onloadViews();", "the views phase call");
		const phase = onlyIndexOf("function onloadViews(this: HandwritingPlugin): void {", "the views phase", onloadCode, "PluginOnload.ts");
		const after = onlyIndexOf("function onloadNoteChrome(this: HandwritingPlugin): void {", "the phase after views", onloadCode, "PluginOnload.ts");
		const host = onlyIndexOf(
			"this.registerEditorExtension(inkOverlayExtension());",
			"the note surface's strip host",
			onloadCode,
			"PluginOnload.ts"
		);
		expect(load, "settings must be read before any surface exists").toBeLessThan(views);
		expect(host, "the strip host is registered in the views phase").toBeGreaterThan(phase);
		expect(host, "the strip host is registered in the views phase").toBeLessThan(after);
	});

	it("has a write path that normalises, applies and saves", () => {
		const at = onlyIndexOf("applyStripFoldOrder(this: HandwritingPlugin, order: readonly string[]): void {", "the fold-order writer", applyCode, "PluginApply.ts");
		const body = applyCode.slice(at, at + 400);
		expect(body).toContain("normalizeFoldOrder(order)");
		expect(body).toContain("setStripFoldOrder(next)");
		expect(body).toContain("this.settings.stripFoldOrder = next;");
	});
});

describe("MobileTools: a strip destroyed inside a timer's window fires nothing", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		vi.useFakeTimers();
		vi.stubGlobal("window", globalThis);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	const build = (
		over: Partial<MobileToolsHost> = {}
	): { doc: FakeDoc; pane: FakeEl; strip: MobileTools } => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const strip = new MobileTools(
			pane as unknown as HTMLElement,
			fakeHost({ activeTool: () => "pen", ...over })
		);
		doc.flushFrames();
		return { doc, pane, strip };
	};

	it("the recording dot sits right after the grip, before every button", () => {
		const { pane } = build({ recordingOn: () => true });
		const row = pane.querySelector(".handwriting-mobile-tools-face");
		expect(row, "the strip was not built").not.toBeNull();

		const kids = row!.children;
		const at = (cls: string): number => kids.findIndex((k) => k.classes.has(cls));
		const dot = at("handwriting-recording-dot");
		const grip = at("handwriting-tools-grip");
		expect(dot, "the recording dot is not on the strip").toBeGreaterThan(-1);
		expect(grip, "the grip is not on the strip").toBeGreaterThan(-1);

		expect(dot, "the dot is not beside the grip").toBe(grip + 1);
		expect(kids.filter((k) => k.classes.has("handwriting-recording-dot"))).toHaveLength(1);
	});

	it("the recording dot's hold does not toggle diagnostics", () => {
		const exec = vi.fn();
		const { pane, strip } = build({ exec });
		const dot = pane.querySelector(".handwriting-recording-dot");
		expect(dot, "the recording dot is on the strip").not.toBeNull();

		dot!.fire("pointerdown", { preventDefault: () => {} });
		strip.destroy();
		vi.advanceTimersByTime(2000);

		expect(exec).not.toHaveBeenCalledWith("handwriting:toggle-diagnostics");
	});

	it("a quick-pen chip's hold does not forget the preset", () => {
		markToolPicked();
		const forgetPreset = vi.fn();
		const { doc, pane, strip } = build({
			presetsFor: () => [{ tool: "pen", hex: "#1a1a1a", name: "black", size: 1 }],
			forgetPreset,
		});
		const penBtn = pane.findByTipLabel("Pen");
		expect(penBtn, "the pen button is on the strip").not.toBeNull();
		penBtn!.fire("pointerenter", { pointerType: "mouse" });
		doc.flushFrames();
		const chip = pane.querySelector(".handwriting-preset-chip");
		expect(chip, "the open pop carries a quick-pen chip").not.toBeNull();

		chip!.fire("pointerdown", { preventDefault: () => {} });
		strip.destroy();
		vi.advanceTimersByTime(2000);

		expect(forgetPreset).not.toHaveBeenCalled();
	});

	it("a chip's hold does not survive the row being repainted under it", () => {
		markToolPicked();
		const forgetPreset = vi.fn();
		const { doc, pane, strip } = build({
			presetsFor: () => [{ tool: "pen", hex: "#1a1a1a", name: "black", size: 1 }],
			forgetPreset,
		});
		const penBtn = pane.findByTipLabel("Pen");
		penBtn!.fire("pointerenter", { pointerType: "mouse" });
		doc.flushFrames();
		const chip = pane.querySelector(".handwriting-preset-chip");
		expect(chip).not.toBeNull();

		chip!.fire("pointerdown", { preventDefault: () => {} });
		strip.refreshNow();
		doc.flushFrames();
		vi.advanceTimersByTime(2000);

		expect(forgetPreset).not.toHaveBeenCalled();
	});

	it("a hold that already forgot ignores the contextmenu the release fires after it", () => {
		markToolPicked();
		const forgetPreset = vi.fn();
		const { doc, pane } = build({
			presetsFor: () => [{ tool: "pen", hex: "#1a1a1a", name: "black", size: 1 }],
			forgetPreset,
		});
		const penBtn = pane.findByTipLabel("Pen");
		penBtn!.fire("pointerenter", { pointerType: "mouse" });
		doc.flushFrames();
		const chip = pane.querySelector(".handwriting-preset-chip");
		expect(chip, "the open pop carries a quick-pen chip").not.toBeNull();

		chip!.fire("pointerdown", { preventDefault: () => {} });
		vi.advanceTimersByTime(600);
		expect(forgetPreset).toHaveBeenCalledTimes(1);

		chip!.fire("contextmenu");
		expect(forgetPreset).toHaveBeenCalledTimes(1);
	});

	it("ITEM 73: a hold-delete's neighbour is not forgotten by the release's contextmenu after the row rebuilds", () => {
		markToolPicked();
		const presets: InkPreset[] = [
			{ tool: "pen", hex: "#1a1a1a", name: "black", size: 1 },
			{ tool: "pen", hex: "#dd2222", name: "red", size: 1 },
		];
		const forgetPreset = vi.fn((_tool: string, index: number) => {
			presets.splice(index, 1);
		});
		const { doc, pane } = build({ presetsFor: () => presets, forgetPreset });
		const collectChips = (el: FakeEl): FakeEl[] =>
			el.children.flatMap((k) => (k.classes.has("handwriting-preset-chip") ? [k] : collectChips(k)));

		const penBtn = pane.findByTipLabel("Pen");
		penBtn!.fire("pointerenter", { pointerType: "mouse" });
		doc.flushFrames();
		const before = collectChips(pane);
		expect(before, "two starred presets should draw two chips").toHaveLength(2);

		before[0]!.fire("pointerdown", { preventDefault: () => {} });
		vi.advanceTimersByTime(600);
		doc.flushFrames();
		expect(forgetPreset).toHaveBeenCalledTimes(1);
		expect(presets).toHaveLength(1);

		const after = collectChips(pane);
		expect(after, "the row should have rebuilt down to one chip").toHaveLength(1);

		after[0]!.fire("contextmenu", { preventDefault: () => {} });
		expect(forgetPreset, "the neighbour was forgotten by the stray release contextmenu").toHaveBeenCalledTimes(1);
		expect(presets).toHaveLength(1);
	});

	it("the hover tooltip does not appear", () => {
		const { pane, strip } = build();
		const tip = pane.querySelector(".handwriting-strip-tip");
		expect(tip, "the strip carries its tooltip element").not.toBeNull();
		const undo = pane.findByTipLabel("Undo");
		expect(undo, "the undo button is on the strip").not.toBeNull();

		undo!.fire("pointerenter", { pointerType: "mouse" });
		strip.destroy();
		vi.advanceTimersByTime(2000);

		expect(tip!.classes.has("is-showing")).toBe(false);
	});
});

describe("MobileTools: dragging the toolbar to an anchor", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		vi.useFakeTimers();
		vi.stubGlobal("window", globalThis);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	interface DragRig {
		doc: FakeDoc;
		pane: FakeEl;
		strip: MobileTools;
		el: FakeEl;
		pill: FakeEl;
		grip: FakeEl;
		placed: string[];
	}

	const buildDrag = (over: Partial<MobileToolsHost> = {}): DragRig => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const placed: string[] = [];
		const strip = new MobileTools(
			pane as unknown as HTMLElement,
			fakeHost({ setPlacement: (corner) => void placed.push(corner), ...over })
		);
		strip.setCollapsed(false);
		const el = pane.querySelector(".handwriting-mobile-tools");
		const pill = pane.querySelector(".handwriting-pen-pill");
		const grip = pane.querySelector(".handwriting-tools-grip");
		if (!el || !pill || !grip) throw new Error("the strip, its pill or its grip was not built");
		return { doc, pane, strip, el, pill, grip, placed };
	};

	interface Resting {
		left: number;
		top: number;
		width: number;
		height: number;
	}
	const liveRect = (el: FakeEl, resting: Resting): void => {
		el.getBoundingClientRect = (): {
			left: number;
			top: number;
			right: number;
			bottom: number;
			width: number;
			height: number;
		} => {
			const seen = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(el.style.transform ?? "");
			const dx = seen ? Number(seen[1]) : 0;
			const dy = seen ? Number(seen[2]) : 0;
			return {
				left: resting.left + dx,
				top: resting.top + dy,
				right: resting.left + resting.width + dx,
				bottom: resting.top + resting.height + dy,
				width: resting.width,
				height: resting.height,
			};
		};
	};

	const gesture = (rig: DragRig, on: FakeEl, dx: number, dy: number): void => {
		on.fire("pointerdown", { pointerId: 7, clientX: 100, clientY: 100 });
		on.fire("pointermove", { pointerId: 7, clientX: 100 + dx, clientY: 100 + dy });
		rig.doc.fire("pointerup", { pointerId: 7 });
	};

	it("only the handles drag: the same gesture on a BUTTON moves nothing", () => {
		const rig = buildDrag();
		const undo = rig.pane.findByTipLabel("Undo");
		if (!undo) throw new Error("the undo button is on the strip");

		gesture(rig, undo, 300, 400);

		expect(rig.el.style.transform ?? "", "a button press translated the strip").toBe("");
		expect(rig.el.classes.has("is-dragging")).toBe(false);
		expect(rig.placed, "a button press moved the toolbar's placement").toEqual([]);

		gesture(rig, rig.grip, 300, 400);
		expect(rig.placed.length, "the grip is draggable").toBe(1);
	});

	it("the grip is the strip's leading element and takes pointer capture", () => {
		const rig = buildDrag();
		expect(rig.el.querySelector(".handwriting-mobile-tools-face")?.children[0], "the grip is not the row's first element").toBe(rig.grip);
		expect(rig.grip.querySelector(".handwriting-tools-grip-dots")).not.toBeNull();

		rig.grip.fire("pointerdown", { pointerId: 3, clientX: 0, clientY: 0 });
		expect(rig.grip.captured, "the handle did not capture the pointer").toBe(3);
		rig.doc.fire("pointerup", { pointerId: 3 });
		expect(rig.grip.captured).toBeNull();
	});

	it("a tap on the pill still opens the strip; a drag on it does not", () => {
		const rig = buildDrag();
		rig.strip.setCollapsed(true);
		expect(rig.el.classes.has("is-collapsed")).toBe(true);

		gesture(rig, rig.pill, 3, 4);
		rig.pill.fire("click");
		expect(rig.el.classes.has("is-collapsed"), "a tap on the pill no longer opens the strip").toBe(
			false
		);
		expect(rig.placed, "a tap moved the placement").toEqual([]);

		rig.strip.setCollapsed(true);
		gesture(rig, rig.pill, 0, 120);
		rig.pill.fire("click");
		expect(rig.el.classes.has("is-collapsed"), "a drag on the pill opened the strip").toBe(true);
		expect(rig.placed.length, "a drag on the pill did not place it").toBe(1);
	});

	it("a drop hands the chosen anchor to the setter both surfaces share", () => {
		const rig = buildDrag();
		rig.pane.rect = { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 };
		rig.el.rect = { left: 592, top: 8, right: 992, bottom: 48, width: 400, height: 40 };

		gesture(rig, rig.grip, -560, 700);

		expect(rig.placed).toEqual(["bottom-left"]);
		expect(rig.el.style.transform).toBe("");
		expect(rig.el.classes.has("is-dragging")).toBe(false);
	});

	it("a drag to the right-middle row persists that anchor and does not collapse", () => {
		const rig = buildDrag();
		rig.pane.rect = { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 };
		rig.el.rect = { left: 592, top: 8, right: 992, bottom: 48, width: 400, height: 40 };

		gesture(rig, rig.grip, 0, 372);

		expect(rig.placed).toEqual(["middle-right"]);
		expect(rig.el.style.transform).toBe("");
		expect(rig.el.classes.has("is-dragging")).toBe(false);
		expect(rig.el.classes.has("is-collapsed"), "the drag was mistaken for a tap/collapse").toBe(
			false
		);
	});

	it("Escape mid-drag puts the strip back and writes no placement", () => {
		const rig = buildDrag();
		rig.pane.rect = { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 };
		rig.el.rect = { left: 592, top: 8, right: 992, bottom: 48, width: 400, height: 40 };

		rig.grip.fire("pointerdown", { pointerId: 4, clientX: 100, clientY: 100 });
		rig.grip.fire("pointermove", { pointerId: 4, clientX: -460, clientY: 800 });
		expect(rig.el.style.transform, "the drag is not live").toContain("translate(-560px, 700px)");
		expect(rig.el.classes.has("is-dragging")).toBe(true);

		rig.doc.fire("keydown", { key: "Escape", defaultPrevented: false, stopPropagation: () => {} });

		expect(rig.el.style.transform, "Escape left the strip where the drag had it").toBe("");
		expect(rig.el.classes.has("is-dragging")).toBe(false);
		expect(rig.placed, "a cancelled drag still wrote a placement").toEqual([]);

		rig.doc.fire("pointerup", { pointerId: 4 });
		expect(rig.placed).toEqual([]);
	});

	it("a dodge recomputed mid-drag keeps the drag's offset", () => {
		const rig = buildDrag();
		rig.pane.rect = { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 };
		rig.el.rect = { left: 800, top: 8, right: 992, bottom: 48, width: 192, height: 40 };
		const actions = rig.pane.createDiv({ cls: "view-actions" });
		actions.rect = { left: 900, top: 0, right: 990, bottom: 40, width: 90, height: 40 };

		rig.strip.setCorner("top-right");
		expect(rig.pane.querySelector(".view-actions"), "the pane's actions row").toBe(actions);
		expect(rig.el.style.transform, "the actions row is not being dodged at all").toBe(
			"translate(-100px, 0px)"
		);

		rig.grip.fire("pointerdown", { pointerId: 9, clientX: 100, clientY: 100 });
		rig.grip.fire("pointermove", { pointerId: 9, clientX: 130, clientY: 140 });
		expect(rig.el.style.transform).toBe("translate(-70px, 40px) scale(1.04)");

		rig.strip.setCorner("top-right");

		expect(
			rig.el.style.transform,
			"the clearance erased the drag's offset instead of composing with it"
		).toBe("translate(-70px, 40px) scale(1.04)");
		expect(rig.pill.style.transform).toBe("translate(-70px, 40px) scale(1.04)");
	});

	it("a dodged strip is dropped in the anchors' frame, not the dodge's", () => {
		const rig = buildDrag();
		rig.pane.rect = { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 };
		liveRect(rig.el, { left: 592, top: 8, width: 400, height: 40 });
		const actions = rig.pane.createDiv({ cls: "view-actions" });
		actions.rect = { left: 800, top: 0, right: 990, bottom: 40, width: 190, height: 40 };

		rig.strip.setCorner("top-right");
		expect(rig.el.style.transform, "the strip is not dodging the actions row at all").toBe(
			"translate(-200px, 0px)"
		);

		gesture(rig, rig.grip, 10, 0);

		expect(
			rig.placed,
			"a 10px nudge on a dodged strip was dropped a dodge-width from where it was aimed"
		).toEqual(["top-right"]);
	});

	it("the folded row is shut BEFORE the box is measured, not after", () => {
		const rig = buildDrag();
		rig.pane.rect = { left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800 };
		const resting = { left: 8, top: 190, width: 300, height: 40 };
		liveRect(rig.el, resting);
		const boxed = rig.el.getBoundingClientRect.bind(rig.el);
		rig.el.getBoundingClientRect = () => {
			resting.height = rig.el.classes.has("is-more-open") ? 88 : 40;
			return boxed();
		};
		const more = rig.pane.querySelector(".handwriting-tools-more");
		if (!more) throw new Error("the strip built no More chevron");
		more.fire("click", {});
		expect(rig.el.classes.has("is-more-open"), "the chevron did not open the row").toBe(true);

		gesture(rig, rig.grip, 8, 0);

		expect(
			rig.placed,
			"an open second row measured into the box pushed the drop past the midline"
		).toEqual(["top-left"]);
	});

	it("a pointercancel arms no click swallow: the pill still opens by keyboard", () => {
		const rig = buildDrag();
		rig.pane.rect = { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 };
		liveRect(rig.el, { left: 8, top: 8, width: 300, height: 40 });
		rig.strip.setCollapsed(true);

		rig.pill.fire("pointerdown", { pointerId: 7, clientX: 100, clientY: 100 });
		rig.pill.fire("pointermove", { pointerId: 7, clientX: 140, clientY: 100 });
		rig.doc.fire("pointercancel", { pointerId: 7 });

		rig.pill.fire("click", {});

		expect(
			rig.el.classes.has("is-collapsed"),
			"a cancelled drag swallowed the next press on the pill"
		).toBe(false);
	});

	it("only the primary left button drags the grip", () => {
		const rig = buildDrag();
		rig.pane.rect = { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 };
		liveRect(rig.el, { left: 8, top: 8, width: 300, height: 40 });

		rig.grip.fire("pointerdown", { pointerId: 7, clientX: 100, clientY: 100, button: 2 });
		rig.grip.fire("pointermove", { pointerId: 7, clientX: 400, clientY: 700 });
		rig.doc.fire("pointerup", { pointerId: 7 });
		expect(rig.placed, "a right-button drag moved the toolbar").toEqual([]);

		rig.grip.fire("pointerdown", { pointerId: 8, clientX: 100, clientY: 100, isPrimary: false, pointerType: "touch" });
		rig.grip.fire("pointermove", { pointerId: 8, clientX: 400, clientY: 700 });
		rig.doc.fire("pointerup", { pointerId: 8 });
		expect(rig.placed, "a secondary contact dragged the toolbar").toEqual([]);
	});
});

describe("zoom bar visibility and Infinite Canvas", () => {
	const fakeOverride = (
		values: Record<string, boolean>,
		listeners: ((path: string) => void)[] = []
	): CanvasNoteOverride =>
		({
			canvasForNote: (path: string | null, globalDefault: boolean) =>
				path !== null && path in values ? values[path]! : globalDefault,
			onChanged: (listener: (path: string) => void) => {
				listeners.push(listener);
				return () => {
					const i = listeners.indexOf(listener);
					if (i >= 0) listeners.splice(i, 1);
				};
			},
		}) as unknown as CanvasNoteOverride;

	const zoomGroup = (pane: FakeEl) => pane.querySelector(".handwriting-note-viewport-controls")!;

	beforeEach(() => {
		resetPenToolsForTest();
		resetNoteZoomControlsForTest();
		setCanvasNoteOverrideForTest(null);
	});

	afterEach(() => {
		setCanvasNoteOverrideForTest(null);
	});

	it("canvas off hides the bar from the first paint, even on Show", () => {
		setNoteZoomControlsMode("show");
		setZoomBarCanvasEnabled(false);
		const pane = new FakeEl("div", new FakeDoc());
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport() }));
		expect(zoomGroup(pane).classes.has("is-hidden")).toBe(true);
		strip.destroy();
	});

	it("turning the canvas off and on again moves an open bar both ways", () => {
		const pane = new FakeEl("div", new FakeDoc());
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport() }));
		expect(zoomGroup(pane).classes.has("is-hidden")).toBe(false);
		setZoomBarCanvasEnabled(false);
		expect(zoomGroup(pane).classes.has("is-hidden")).toBe(true);
		setZoomBarCanvasEnabled(true);
		expect(zoomGroup(pane).classes.has("is-hidden")).toBe(false);
		strip.destroy();
	});

	it("the user's own Hide survives the canvas coming back on", () => {
		setNoteZoomControlsMode("hide");
		const pane = new FakeEl("div", new FakeDoc());
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport() }));
		setZoomBarCanvasEnabled(false);
		setZoomBarCanvasEnabled(true);
		expect(zoomGroup(pane).classes.has("is-hidden")).toBe(true);
		strip.destroy();
	});

	it("a note's own override beats the global, in both directions", () => {
		setCanvasNoteOverrideForTest(fakeOverride({ "on.md": true, "off.md": false }));
		setZoomBarCanvasEnabled(false);
		const onPane = new FakeEl("div", new FakeDoc());
		const onStrip = new MobileTools(onPane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport(), notePath: () => "on.md" }));
		expect(zoomGroup(onPane).classes.has("is-hidden"), "override on, global off").toBe(false);

		setZoomBarCanvasEnabled(true);
		const offPane = new FakeEl("div", new FakeDoc());
		const offStrip = new MobileTools(offPane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport(), notePath: () => "off.md" }));
		expect(zoomGroup(offPane).classes.has("is-hidden"), "override off, global on").toBe(true);
		onStrip.destroy();
		offStrip.destroy();
	});

	it("two notes open at once, opposite overrides, each bar by its own note", () => {
		setCanvasNoteOverrideForTest(fakeOverride({ "on.md": true, "off.md": false }));
		setZoomBarCanvasEnabled(false);
		const onPane = new FakeEl("div", new FakeDoc());
		const offPane = new FakeEl("div", new FakeDoc());
		const onStrip = new MobileTools(onPane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport(), notePath: () => "on.md" }));
		const offStrip = new MobileTools(offPane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport(), notePath: () => "off.md" }));
		expect(zoomGroup(onPane).classes.has("is-hidden")).toBe(false);
		expect(zoomGroup(offPane).classes.has("is-hidden")).toBe(true);
		onStrip.destroy();
		offStrip.destroy();
	});

	it("a note with no override falls back to the global", () => {
		setCanvasNoteOverrideForTest(fakeOverride({ "other.md": true }));
		setZoomBarCanvasEnabled(false);
		const pane = new FakeEl("div", new FakeDoc());
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport(), notePath: () => "plain.md" }));
		expect(zoomGroup(pane).classes.has("is-hidden")).toBe(true);
		strip.destroy();
	});

	it("an override change repaints the strip over THAT note and no other", () => {
		const listeners: ((path: string) => void)[] = [];
		const values: Record<string, boolean> = { "mine.md": false, "theirs.md": true };
		setCanvasNoteOverrideForTest(fakeOverride(values, listeners));
		const mine = new FakeEl("div", new FakeDoc());
		const theirs = new FakeEl("div", new FakeDoc());
		const mineStrip = new MobileTools(mine as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport(), notePath: () => "mine.md" }));
		const theirsStrip = new MobileTools(theirs as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport(), notePath: () => "theirs.md" }));
		expect(zoomGroup(mine).classes.has("is-hidden")).toBe(true);
		expect(zoomGroup(theirs).classes.has("is-hidden")).toBe(false);

		values["mine.md"] = true;
		values["theirs.md"] = false;
		for (const listener of [...listeners]) listener("mine.md");
		expect(zoomGroup(mine).classes.has("is-hidden"), "the note that changed").toBe(false);
		expect(zoomGroup(theirs).classes.has("is-hidden"), "the note the event did not name").toBe(false);
		mineStrip.destroy();
		theirsStrip.destroy();
	});

	it("a strip drops its override subscription when it is destroyed", () => {
		const listeners: ((path: string) => void)[] = [];
		setCanvasNoteOverrideForTest(fakeOverride({}, listeners));
		const pane = new FakeEl("div", new FakeDoc());
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport(), notePath: () => "a.md" }));
		expect(listeners.length).toBe(1);
		strip.destroy();
		expect(listeners.length).toBe(0);
	});

	it("refreshNoteZoomControlsAll pushes into strips built before anyone subscribed", () => {
		const values: Record<string, boolean> = { "a.md": true };
		setCanvasNoteOverrideForTest(fakeOverride(values));
		const pane = new FakeEl("div", new FakeDoc());
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport(), notePath: () => "a.md" }));
		expect(zoomGroup(pane).classes.has("is-hidden")).toBe(false);
		values["a.md"] = false;
		refreshNoteZoomControlsAll();
		expect(zoomGroup(pane).classes.has("is-hidden")).toBe(true);
		strip.destroy();
	});

	it("main.ts tells the strip about the canvas at load and at the row", () => {
		const code = codeOnly(settingsSrc);
		const tab = codeOnly(tabSrc);
		expect(code.includes("setZoomBarCanvasEnabled(this.settings.extendCanvasWhileScrolling)"), "at load").toBe(true);
		expect(tab.includes("setZoomBarCanvasEnabled(on)"), "at the row").toBe(true);
		expect(tab.includes("refreshNoteZoomControlsAll()"), "the push").toBe(true);
	});
});

describe("zoom bar on a regular note follows its own row", () => {
	const zoomGroup = (pane: FakeEl) => pane.querySelector(".handwriting-note-viewport-controls")!;

	beforeEach(() => {
		resetPenToolsForTest();
		resetNoteZoomControlsForTest();
		setCanvasNoteOverrideForTest(null);
	});

	afterEach(() => {
		resetNoteZoomControlsForTest();
	});

	it("a regular note: Off, the default, hides the bar; On shows it; Auto shows it and steps aside while the pen writes; at first paint and live", () => {
		setZoomBarCanvasEnabled(false);
		setRegularNoteZoomOn(true);
		const seen: Record<string, [boolean, boolean]> = {};
		for (const mode of ["hide", "show", "auto"] as const) {
			setRegularNoteZoomBarMode(mode);
			setNoteZoomControlsMode(mode === "hide" ? "show" : "hide");
			const pane = new FakeEl("div", new FakeDoc());
			const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport(), notePath: () => "plain.md" }));
			strip.setInking(true);
			seen[mode] = [zoomGroup(pane).classes.has("is-hidden"), zoomGroup(pane).classes.has("is-inking")];
			strip.destroy();
		}
		expect(seen, "[hidden, stepped aside while writing] on a regular note").toEqual({ hide: [true, false], show: [false, false], auto: [false, true] });
		resetNoteZoomControlsForTest();
		setZoomBarCanvasEnabled(false);
		setRegularNoteZoomOn(true);
		const pane = new FakeEl("div", new FakeDoc());
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport(), notePath: () => "plain.md" }));
		const live: boolean[] = [zoomGroup(pane).classes.has("is-hidden")];
		for (const step of [() => setRegularNoteZoomBarMode("show"), () => setNoteZoomControlsMode("hide"), () => setRegularNoteZoomBarMode("auto"), () => setNoteZoomControlsMode("show"), () => setRegularNoteZoomBarMode("hide")]) {
			step();
			live.push(zoomGroup(pane).classes.has("is-hidden"));
		}
		expect(live, "hidden at open, then after regular On, canvas Off, regular Auto, canvas On, regular Off").toEqual([true, false, false, false, false, true]);
		strip.destroy();
	});

	it("a canvas note's bar is unchanged: Off hides it, On and Auto show it, and Auto steps aside while the pen writes", () => {
		setRegularNoteZoomOn(true);
		const seen: Record<string, [boolean, boolean]> = {};
		for (const mode of ["hide", "show", "auto"] as const) {
			setNoteZoomControlsMode(mode);
			setRegularNoteZoomBarMode(mode === "auto" ? "show" : "auto");
			const pane = new FakeEl("div", new FakeDoc());
			const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport(), notePath: () => "canvas.md" }));
			strip.setInking(true);
			seen[mode] = [zoomGroup(pane).classes.has("is-hidden"), zoomGroup(pane).classes.has("is-inking")];
			strip.destroy();
		}
		expect(seen, "[hidden, stepped aside while writing] on a canvas note").toEqual({ hide: [true, false], show: [false, false], auto: [false, true] });
	});
});

describe("styles.css - Boox mode keeps the strip's return delay, drops only the fade (item 37)", () => {
	function transitionOf(selectorPrefix: string): string | null {
		const code = codeOnly(css);
		const re = new RegExp(`body\\.handwriting-boox ${selectorPrefix}[^{]*\\{([^}]*)\\}`);
		const m = code.match(re);
		const decl = m?.[1]?.match(/transition\s*:\s*([^;]+);/);
		return decl ? decl[1]!.trim() : null;
	}

	it("the base (not inking) rule keeps a 160ms delay on both opacity and visibility", () => {
		const t = transitionOf("\\.handwriting-mobile-tools(?!\\.is-inking)");
		expect(t, "no boox transition rule found for the base strip").not.toBeNull();
		expect(t).toMatch(/opacity\s+0s\s+linear\s+160ms/);
		expect(t).toMatch(/visibility\s+0s\s+linear\s+160ms/);
		expect(t, "the base rule must not disable the return delay entirely").not.toBe("none");
	});

	it("the is-inking (hide) override has no delay to preserve", () => {
		const t = transitionOf("\\.handwriting-mobile-tools\\.is-inking");
		expect(t, "no boox is-inking override found").not.toBeNull();
		expect(t).not.toMatch(/160ms/);
	});
});

describe("MobileTools: pen size slider lands exactly on its default and max (item 137)", () => {
	function findByAria(el: FakeEl, aria: string): FakeEl | null {
		for (const kid of el.children) {
			if (kid.getAttribute("aria-label") === aria) return kid;
			const deep = findByAria(kid, aria);
			if (deep) return deep;
		}
		return null;
	}

	it("min/step reach the default width and the max width with no remainder", () => {
		const pane = new FakeEl("div", new FakeDoc());
		new MobileTools(pane as unknown as HTMLElement, fakeHost());
		const input = findByAria(pane, "Pen size");
		expect(input, "no Pen size slider was built").not.toBeNull();
		const min = Number(input!.getAttribute("min"));
		const max = Number(input!.getAttribute("max"));
		const step = Number(input!.getAttribute("step"));
		const defaultPx = Math.round(1 * DEFAULT_PEN.baseWidth * 1000) / 1000;
		const maxPx = Math.round(3 * DEFAULT_PEN.baseWidth * 1000) / 1000;
		expect(maxPx).toBe(max);
		const stepsToDefault = (defaultPx - min) / step;
		const stepsToMax = (maxPx - min) / step;
		expect(
			Math.abs(stepsToDefault - Math.round(stepsToDefault)),
			`default width ${defaultPx}px is ${Math.abs(defaultPx - min - Math.round(stepsToDefault) * step).toFixed(3)}px off the nearest grid point from min ${min}px, step ${step}px`
		).toBeLessThan(1e-6);
		expect(
			Math.abs(stepsToMax - Math.round(stepsToMax)),
			`max width ${maxPx}px is ${Math.abs(maxPx - min - Math.round(stepsToMax) * step).toFixed(3)}px off the nearest grid point from min ${min}px, step ${step}px`
		).toBeLessThan(1e-6);
	});
});

describe("styles.css - the eraser mode chips tie the host's tablet padding rule (item 147)", () => {
	const SELECTOR = ".handwriting-slider-pop button.handwriting-mode-chip";
	function paddingsFor(selector: string): string[] {
		const values: string[] = [];
		postcss.parse(css).walkRules((rule) => {
			if (!rule.selectors.some((sel) => sel.trim() === selector)) return;
			rule.walkDecls("padding", (d) => {
				values.push(d.value.trim());
			});
		});
		return values;
	}

	it("ties the host's (0,2,1) tablet padding rule with the chip's own padding, not the swatch's zero", () => {
		const values = paddingsFor(SELECTOR);
		expect(values, "the chip has a tying rule").not.toHaveLength(0);
		expect(values, "a padding:0 here shrinks the 30px chips to 16px on every device").not.toContain("0");
		expect(values).toContain("7px 8px");
	});

	it("keeps the swatch, preset chip and star in the padding:0 tie", () => {
		for (const name of ["color-swatch", "preset-chip", "preset-star"]) {
			expect(paddingsFor(`.handwriting-slider-pop button.handwriting-${name}`)).toContain("0");
		}
	});
});

describe("MobileTools: folding the strip closes its own open pop (item 101)", () => {
	function buildWithEraserPopOpen(): { doc: FakeDoc; pane: FakeEl; strip: MobileTools } {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const eraser = { value: false };
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ eraserOn: () => eraser.value }));
		eraser.value = true;
		strip.refreshNow();
		return { doc, pane, strip };
	}

	it("the first Escape after folding reaches the editor instead of being swallowed", () => {
		const { doc, pane, strip } = buildWithEraserPopOpen();
		strip.setCollapsed(true);
		const preventDefault = vi.fn();
		const stopPropagation = vi.fn();
		doc.fire("keydown", { key: "Escape", target: pane, preventDefault, stopPropagation });
		expect(preventDefault, "Escape was consumed even though the strip is folded").not.toHaveBeenCalled();
		expect(stopPropagation, "Escape was consumed even though the strip is folded").not.toHaveBeenCalled();
	});

	it("CONTROL: an open pop on an UNFOLDED strip still consumes the first Escape", () => {
		const { doc, pane } = buildWithEraserPopOpen();
		const preventDefault = vi.fn();
		const stopPropagation = vi.fn();
		doc.fire("keydown", { key: "Escape", target: pane, preventDefault, stopPropagation });
		expect(preventDefault, "control: an open pop on a visible strip should still consume Escape").toHaveBeenCalled();
		expect(stopPropagation).toHaveBeenCalled();
	});
});

describe("MobileTools: pill tooltip and recording dot (items 138, 139, 173)", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		setStripFoldOrder(DEFAULT_FOLD_ORDER);
		vi.useFakeTimers();
		vi.stubGlobal("window", globalThis);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	const build = (
		over: Partial<MobileToolsHost> = {}
	): { doc: FakeDoc; pane: FakeEl; strip: MobileTools; row: FakeEl } => {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ activeTool: () => "pen", ...over }));
		doc.flushFrames();
		const row = pane.querySelector(".handwriting-mobile-tools");
		if (!row) throw new Error("no strip was built");
		if (row.classes.has("is-collapsed")) pane.querySelector(".handwriting-pen-pill")!.fire("click");
		return { doc, pane, strip, row };
	};

	const measurable = (pane: FakeEl, row: FakeEl): void => {
		(row as unknown as { parentElement: unknown }).parentElement = pane;
		(row as unknown as { clientWidth: number }).clientWidth = 0;
		const face = row.querySelector(".handwriting-mobile-tools-face");
		if (face) (face as unknown as { clientWidth: number }).clientWidth = 0;
		(pane as unknown as { clientWidth: number }).clientWidth = 400;
	};

	it("138: the folded pill's hover tip is not inside the strip that is hidden while folded", () => {
		const { pane, row } = build();
		const pill = pane.querySelector(".handwriting-pen-pill");
		expect(pill, "the pill is built").not.toBeNull();
		pill!.fire("pointerenter", { pointerType: "mouse" });
		vi.advanceTimersByTime(400);
		const tip = pane.querySelector(".handwriting-pill-tip");
		expect(tip, "the pill has its own tip element").not.toBeNull();
		expect(row.contains(tip), "the tip is under the strip, which is display:none while folded").toBe(false);
		expect(pane.children.includes(tip as FakeEl), "the tip is on the strip's parent, beside the pill").toBe(true);
		expect(tip!.classes.has("is-showing"), "hovering the pill shows its tip").toBe(true);
		expect(tip!.textContent).toBe("Pen tools");
	});

	it("138: the strip's own buttons still use the tip inside the strip", () => {
		const { pane, row } = build();
		const undo = pane.findByTipLabel("Undo");
		undo!.fire("pointerenter", { pointerType: "mouse" });
		vi.advanceTimersByTime(400);
		const stripTip = row.querySelector(".handwriting-strip-tip");
		expect(stripTip!.classes.has("is-showing")).toBe(true);
		expect(pane.querySelector(".handwriting-pill-tip")!.classes.has("is-showing")).toBe(false);
	});

	it("138: destroy takes the pill's tip away with the pill", () => {
		const { pane, strip } = build();
		const tip = pane.querySelector(".handwriting-pill-tip") as FakeEl;
		expect(tip).not.toBeNull();
		const removed = vi.spyOn(tip, "remove");
		strip.destroy();
		expect(removed).toHaveBeenCalledTimes(1);
	});

	it("138: a pill at a bottom corner puts its tip above it, beside the pill", () => {
		const { pane } = build();
		const pill = pane.querySelector(".handwriting-pen-pill") as FakeEl;
		const tip = pane.querySelector(".handwriting-pill-tip") as FakeEl;
		pill.classes.add("handwriting-corner-bottom-right");
		Object.assign(pill, { offsetTop: 300, offsetHeight: 32, offsetLeft: 20 });
		Object.assign(tip, { offsetHeight: 24, offsetWidth: 60 });
		(pane as unknown as { clientWidth: number }).clientWidth = 400;
		(pill as unknown as { parentElement: unknown }).parentElement = pane;
		pill.fire("pointerenter", { pointerType: "mouse" });
		vi.advanceTimersByTime(400);
		expect(tip.style.top).toBe("270px");
		expect(tip.style.left).toBe("20px");
	});

	it("139: after the strip lays out, the dot is still right after the grip, before every button", () => {
		const { pane, row, strip } = build({ recordingOn: () => true });
		measurable(pane, row);
		(strip as unknown as { layoutOverflow(): void }).layoutOverflow();
		const kids = row.querySelector(".handwriting-mobile-tools-face")!.children;
		const dot = kids.findIndex((k) => k.classes.has("handwriting-recording-dot"));
		const grip = kids.findIndex((k) => k.classes.has("handwriting-tools-grip"));
		const pen = kids.findIndex((k) => k.dataset.tipLabel === "Pen");
		expect(dot).toBeGreaterThan(-1);
		expect(pen, "the Pen button is on the row").toBeGreaterThan(-1);
		expect(dot, "the dot is right after the grip").toBe(grip + 1);
		expect(dot, "the dot lands after Pen").toBeLessThan(pen);
	});

	it("173: flipping the recording state re-runs the fold once, and an unchanged refresh does not", () => {
		let recording = false;
		const { strip } = build({ recordingOn: () => recording });
		const layout = vi.spyOn(strip as unknown as { layoutOverflow(): void }, "layoutOverflow");
		strip.refreshNow();
		expect(layout, "nothing changed").toHaveBeenCalledTimes(0);
		recording = true;
		strip.refreshNow();
		expect(layout, "recording began: the dot took a cell").toHaveBeenCalledTimes(1);
		strip.refreshNow();
		expect(layout, "unchanged").toHaveBeenCalledTimes(1);
		recording = false;
		strip.refreshNow();
		expect(layout, "recording ended: the dot gave the cell back").toHaveBeenCalledTimes(2);
	});
});

describe("step-aside by opacity only, unhittable while invisible (lane LAG)", () => {
	function rule(selector: string): string {
		const code = codeOnly(css);
		const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const m = code.match(new RegExp(`(^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`, "m"));
		return m?.[2] ?? "";
	}
	function withTimers(): { doc: FakeDoc; fire: () => void; pending: () => number; cleared: () => number } {
		const doc = new FakeDoc();
		const queued = new Map<number, () => void>();
		let next = 1, clears = 0;
		Object.assign(doc.defaultView, {
			setTimeout: (fn: () => void, ms: number): number => { expect(ms).toBe(160); queued.set(next, fn); return next++; },
			clearTimeout: (id: number): void => { if (queued.delete(id)) clears++; },
		});
		return {
			doc,
			fire: () => { const fns = [...queued.values()]; queued.clear(); for (const fn of fns) fn(); },
			pending: () => queued.size,
			cleared: () => clears,
		};
	}

	it("no step-aside rule transitions or sets visibility", () => {
		for (const sel of [".handwriting-mobile-tools", ".handwriting-pen-pill"]) {
			const base = rule(sel);
			expect(base, `${sel} base rule found`).toMatch(/transition\s*:/);
			expect(base, `${sel} base transition`).not.toMatch(/visibility/);
		}
		const zoom = codeOnly(css).match(/\.handwriting-note-viewport-controls\s*\{\s*position:absolute[^}]*\}/)?.[0] ?? "";
		expect(zoom, "zoom controls base rule found").toMatch(/transition\s*:/);
		expect(zoom).not.toMatch(/visibility/);
		const inking = rule(".handwriting-note-viewport-controls.is-inking");
		expect(inking).toMatch(/opacity\s*:\s*0/);
		expect(inking).toMatch(/pointer-events\s*:\s*none/);
		expect(inking).not.toMatch(/visibility/);
		expect(rule(".handwriting-note-viewport-controls.is-stepping-back")).toMatch(/pointer-events\s*:\s*none/);
	});

	it("a lift keeps the strip, pill and zoom bar unhittable for 160ms, then releases them", () => {
		const t = withTimers();
		const pane = new FakeEl("div", t.doc);
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport() }));
		const els = [".handwriting-mobile-tools", ".handwriting-pen-pill", ".handwriting-note-viewport-controls"].map((s) => pane.querySelector(s)!);
		strip.setInking(true);
		expect(els.map((e) => e.classes.has("is-inking"))).toEqual([true, true, true]);
		expect(els.map((e) => e.classes.has("is-stepping-back"))).toEqual([false, false, false]);
		strip.setInking(false);
		expect(els.map((e) => e.classes.has("is-inking"))).toEqual([false, false, false]);
		expect(els.map((e) => e.classes.has("is-stepping-back"))).toEqual([true, true, true]);
		strip.setInking(false);
		expect(els.map((e) => e.classes.has("is-stepping-back"))).toEqual([true, true, true]);
		t.fire();
		expect(els.map((e) => e.classes.has("is-stepping-back"))).toEqual([false, false, false]);
	});

	it("a pen-down inside the delay cancels it and hides again at once", () => {
		const t = withTimers();
		const pane = new FakeEl("div", t.doc);
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport() }));
		const bar = pane.querySelector(".handwriting-mobile-tools")!;
		strip.setInking(true);
		strip.setInking(false);
		expect(t.pending()).toBe(2);
		strip.setInking(true);
		expect(t.cleared()).toBe(2);
		expect(bar.classes.has("is-stepping-back")).toBe(false);
		expect(bar.classes.has("is-inking")).toBe(true);
	});

	it("destroy cancels a pending release", () => {
		const t = withTimers();
		const pane = new FakeEl("div", t.doc);
		const strip = new MobileTools(pane as unknown as HTMLElement, fakeHost({ noteViewport: fakeNoteViewport() }));
		strip.setInking(true);
		strip.setInking(false);
		strip.destroy();
		expect(t.cleared()).toBe(2);
	});
});

describe("the fold budget on the strip's face", () => {
	const strip = (row: number) => {
		const classes = new Set<string>();
		const el = {
			classList: { contains: (c: string) => classes.has(c) },
			toggleClass: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)),
			style: { setProperty: () => {} },
			parentElement: { clientWidth: 300 },
			offsetWidth: 284,
			clientWidth: 284,
		};
		const face = { offsetWidth: 284, clientWidth: 282, insertBefore: () => {} };
		const id = foldOrder[0]!;
		const fields: Record<string, unknown> = {
			el, face,
			collapseBtn: { offsetWidth: 32 },
			grip: { offsetWidth: 24 },
			recordingDot: { offsetWidth: 0 },
			slider: { pop: { classList: { contains: () => false } } },
			penSlider: { pop: { classList: { contains: () => false } } },
			hlSlider: { pop: { classList: { contains: () => false } } },
			rowOrder: [],
			buttons: [{ el: { offsetWidth: row - 60 - 2 }, spec: { commandId: id } }],
			moreBtn: { offsetWidth: 32 },
			moreRow: { appendChild: () => {} },
			setMoreOpen: () => {},
			appliedGrid: "", appliedPlan: "", appliedOrder: "", panel: 0,
		};
		const s = Object.create(MobileTools.prototype) as MobileTools;
		for (const [k, v] of Object.entries(fields)) Object.defineProperty(s, k, { value: v, writable: true, configurable: true });
		(s as unknown as { layoutOverflow(): void }).layoutOverflow();
		return classes;
	};

	it("fits a 274px row in a 300px pane on one line", () => {
		const c = strip(274);
		expect(c.has("is-more-needed"), "a 274px row folded").toBe(false);
		expect(c.has("is-wrapped"), "a 274px row wrapped").toBe(false);
	});

	it("folds a 275px row in a 300px pane", () => {
		expect(strip(275).has("is-more-needed"), "a 275px row stayed on one line: the border was not counted").toBe(true);
	});
});

describe("MobileTools: a finger tap on a lit nib with its pop closed puts it down", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		resetPenInkForTest();
		clearToolPicked();
		restorePenHardwareEverSeen();
	});
	afterEach(() => {
		resetPenToolsForTest();
		resetPenInkForTest();
		clearToolPicked();
	});

	const surfaces = {
		note: { penInksHere: () => penInkEnabled(), fingerInkAvailable: () => false },
		pdf: { penInksHere: () => penInkEnabled() },
		slides: { penInksHere: () => true },
	} satisfies Record<string, Partial<MobileToolsHost>>;

	function rig(surface: keyof typeof surfaces, nib: "pen" | "highlighter", over: Partial<MobileToolsHost> = {}) {
		const doc = new FakeDoc();
		const pane = new FakeEl("div", doc);
		let active: string = nib;
		const exec = vi.fn((id: string) => {
			if (id === "handwriting:inline-tool-pen") active = "pen";
			if (id === "handwriting:inline-tool-highlighter") active = "highlighter";
			if (id === "handwriting:inline-tool-pen" || id === "handwriting:inline-tool-highlighter") markToolPicked();
		});
		const toasts: string[] = [];
		const writes = vi.fn();
		const host = fakeHost({
			...surfaces[surface],
			activeTool: () => active,
			hasTouch: () => true,
			exec,
			toast: (message: string) => {
				toasts.push(message);
			},
			disarmMouseInkQuietly: () => releaseMouseInkQuietly(),
			setPlacement: writes,
			setEraserWholeStroke: writes,
			setEraserRadiusPx: writes,
			setInkSizeMult: writes,
			pickColor: writes,
			applyPreset: writes,
			starPreset: writes,
			forgetPreset: writes,
			...over,
		});
		const strip = new MobileTools(pane as unknown as HTMLElement, host);
		const button = pane.findByTipLabel(nib === "pen" ? "Pen" : "Highlighter");
		if (!button) throw new Error(`no ${nib} button`);
		const tap = (pointerType: "touch" | "pen" = "touch") => {
			button.fire("click", { pointerType });
			doc.flushFrames();
		};
		const repaint = () => {
			strip.refresh();
			doc.flushFrames();
		};
		const seen = () => ({ tool: active, pop: strip.openNibSlider, lit: button.classList.contains("is-active") });
		return { host, exec, toasts, writes, strip, tap, repaint, seen };
	}

	for (const surface of ["note", "pdf", "slides"] as const) {
		for (const nib of ["pen", "highlighter"] as const) {
			it(`${surface}: a finger tap on the lit ${nib} with its pop closed turns it off; the next tap opens the pop and lights it`, () => {
				const r = rig(surface, nib);
				r.tap();
				r.tap();
				const closedLit = r.seen();
				r.tap();
				const putDown = {
					...r.seen(),
					light: nibIsLit(r.host, nib),
					picked: toolPickedHere(),
					penInk: penInkEnabled(),
					mouseInk: mouseInkEnabled(),
					toasts: [...r.toasts],
				};
				r.tap();
				const reopened = r.seen();
				expect({ closedLit, putDown, reopened }, "lit and closed -> cursor, Keyboard mode not entered -> the next tap opens the pop lit").toEqual({
					closedLit: { tool: nib, pop: null, lit: true },
					putDown: { tool: nib, pop: null, lit: false, light: false, picked: false, penInk: true, mouseInk: false, toasts: ["Handwriting: cursor"] },
					reopened: { tool: nib, pop: nib, lit: true },
				});
				expect(r.exec, "no command runs").not.toHaveBeenCalled();
				expect(r.writes, "no setting written").not.toHaveBeenCalled();
				r.strip.destroy();
			});

			it(`${surface}: after that put-down a pen stroke draws and lights the same ${nib}`, () => {
				const r = rig(surface, nib);
				r.tap();
				r.tap();
				r.tap();
				const putDown = r.seen().lit;
				markPenHardwareSeen();
				r.repaint();
				expect(
					{ putDown, draws: r.host.penInksHere() && penInkEnabled(), after: r.seen(), light: nibIsLit(r.host, nib) },
					"the pen draws and the nib it had lights again",
				).toEqual({ putDown: false, draws: true, after: { tool: nib, pop: null, lit: true }, light: true });
				r.strip.destroy();
			});
		}
	}

	it("the put-down darkens the nib in every open pane", () => {
		const a = rig("note", "pen");
		const b = rig("pdf", "pen");
		a.tap();
		a.tap();
		b.repaint();
		const before = b.seen().lit;
		a.tap();
		b.repaint();
		expect({ before, after: b.seen().lit, light: nibIsLit(b.host, "pen") }, "the second pane goes dark with the first").toEqual({
			before: true,
			after: false,
			light: false,
		});
		a.strip.destroy();
		b.strip.destroy();
	});

	it("pop open: a finger tap closes it and the nib stays lit", () => {
		const r = rig("note", "pen");
		r.tap();
		const open = r.seen();
		r.tap();
		expect({ open, closed: r.seen(), toasts: r.toasts }, "as before this change").toEqual({
			open: { tool: "pen", pop: "pen", lit: true },
			closed: { tool: "pen", pop: null, lit: true },
			toasts: [],
		});
		r.strip.destroy();
	});

	it("a pen tap on the lit nib with its pop closed opens the pop, as before", () => {
		const r = rig("note", "pen");
		r.tap();
		r.tap();
		r.tap("pen");
		expect({ after: r.seen(), toasts: r.toasts, picked: toolPickedHere() }).toEqual({
			after: { tool: "pen", pop: "pen", lit: true },
			toasts: [],
			picked: true,
		});
		r.strip.destroy();
	});

	it("iPhone (finger draws): a finger tap on the lit nib with its pop closed opens the pop, as before", () => {
		const r = rig("note", "pen", { fingerInkAvailable: () => true });
		r.tap();
		const picked = r.seen();
		r.tap();
		expect({ picked, second: r.seen(), toasts: r.toasts }, "first tap picks with no pop; second opens it").toEqual({
			picked: { tool: "pen", pop: null, lit: true },
			second: { tool: "pen", pop: "pen", lit: true },
			toasts: [],
		});
		r.strip.destroy();
	});

	it("a touch device that has never had a pen: a finger tap on the lit nib with its pop closed opens the pop and the nib stays lit, as before", () => {
		resetPenToolsForTest();
		markToolPicked();
		const r = rig("note", "pen");
		const premise = { ever: penHardwareEverSeen(), ...r.seen(), light: nibIsLit(r.host, "pen") };
		r.tap();
		const opened = r.seen();
		r.tap();
		const closed = r.seen();
		r.tap();
		const third = { ...r.seen(), light: nibIsLit(r.host, "pen"), picked: toolPickedHere(), mouseInk: mouseInkEnabled() };
		expect({ premise, opened, closed, third, toasts: r.toasts }, "no pen ever: the tap only toggles the pop, the tool is not put down").toEqual({
			premise: { ever: false, tool: "pen", pop: null, lit: true, light: true },
			opened: { tool: "pen", pop: "pen", lit: true },
			closed: { tool: "pen", pop: null, lit: true },
			third: { tool: "pen", pop: "pen", lit: true, light: true, picked: true, mouseInk: false },
			toasts: [],
		});
		expect(r.exec, "no command runs").not.toHaveBeenCalled();
		expect(r.writes, "no setting written").not.toHaveBeenCalled();
		r.strip.destroy();
	});
});
