/** Mobile app pen mode holds the keyboard from mount until Keyboard mode; desktop keeps its pen-down hold. */
import { Platform } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { InkOverlayPlugin, refreshPenToolsAll } from "./InkOverlay";
import { setKeyboardFocus } from "./InlineFocus";
import { clearInlinePenTrace, formatInlinePenTrace } from "./InlinePenRouterTrace";
import { RigDocument, RigEl } from "./mountRig.test.util";
import { clearToolPicked, markToolPicked } from "./MouseInk";
import { penOnOff, togglePenInput, type PenCommandHost } from "./PenCommand";
import { resetPenInkForTest, setPenInk } from "./PenInk";
import { markPenHardwareSeen, resetPenToolsForTest, restorePenHardwareEverSeen, setPenToolsMode } from "./PenToolsMode";

type Overlay = { container: unknown; ensurePenTools(): void; unmount(): void; destroy(): void };

const wasMobile = Platform.isMobileApp;
const live = new Set<Overlay>();

/** main.ts's command host as far as the keyboard sees it: the flip ends in refreshPenToolsAll (main.ts:253). */
const host: PenCommandHost = {
	tool: () => "pen",
	tipMode: () => false,
	pickPen: () => markToolPicked(),
	afterFlip: () => refreshPenToolsAll(),
};

beforeEach(() => {
	resetPenInkForTest();
	resetPenToolsForTest();
	const g = globalThis as { window?: unknown; ResizeObserver?: unknown; addEventListener?: unknown; removeEventListener?: unknown };
	g.window ??= globalThis;
	g.ResizeObserver ??= class {
		observe(): void {}
		unobserve(): void {}
		disconnect(): void {}
	};
	g.addEventListener ??= () => {};
	g.removeEventListener ??= () => {};
	const proto = InkOverlayPlugin.prototype as unknown as { handleResize(): void; ensurePenToolsInner(): void };
	vi.spyOn(proto, "handleResize").mockImplementation(() => {});
	vi.spyOn(proto, "ensurePenToolsInner").mockImplementation(() => {});
});
afterEach(() => {
	for (const o of live) o.destroy();
	live.clear();
	Platform.isMobileApp = wasMobile;
	clearToolPicked();
	resetPenInkForTest();
	resetPenToolsForTest();
	setDiagnosticsEnabled(false);
	clearInlinePenTrace();
	vi.restoreAllMocks();
});

/** Rig element with working listeners, so the hold's own capture listener and blur listener run. */
function listening<T extends object>(el: T): T & EventTarget & { blur(): void } {
	const t = new EventTarget();
	return Object.assign(el, {
		addEventListener: t.addEventListener.bind(t),
		removeEventListener: t.removeEventListener.bind(t),
		dispatchEvent: t.dispatchEvent.bind(t),
		blur: () => void t.dispatchEvent(new Event("blur")),
	});
}

/** An editor with a real overlay on it: `penSeen` the pen latch, `file` false for a Canvas card, `prior` its own inputmode. */
function editor(opts: { mobile: boolean; penSeen?: boolean; file?: boolean; prior?: string }) {
	Platform.isMobileApp = opts.mobile;
	if (opts.penSeen ?? true) restorePenHardwareEverSeen();
	const doc = new RigDocument();
	const root = listening(new RigEl("div", doc, "markdown-source-view cm-editor"));
	const scrollDOM = root.createDiv({ cls: "cm-scroller" });
	const contentDOM = listening(scrollDOM.createDiv({ cls: "cm-content" }));
	if (opts.prior !== undefined) contentDOM.setAttribute("inputmode", opts.prior);
	const info = opts.file === false ? { editor: {} } : { file: { path: "palm-a.md" }, editor: {} };
	let focused = false;
	const view = {
		dom: root,
		scrollDOM,
		contentDOM,
		get hasFocus() {
			return focused;
		},
		focus: () => void (focused = true),
		state: { field: () => info, selection: { main: { empty: true, from: 0, to: 0, anchor: 0, head: 0 } } },
		dispatch: () => {},
	};
	const overlay = new InkOverlayPlugin(view as never) as unknown as Overlay;
	live.add(overlay);
	const pointer = (pointerType: string, pointerId: number, size: number) =>
		Object.assign(new Event("pointerdown"), { pointerType, pointerId, width: size, height: size, button: 0, buttons: 1, pressure: 0.5, clientX: 200, clientY: 300 });
	return {
		view,
		overlay,
		mounted: () => overlay.container !== null,
		inputmode: () => contentDOM.getAttribute("inputmode"),
		/** A finger at radius 10 lands on the text: pointerdown, then touchstart, in the browser's order. */
		finger: () => {
			root.dispatchEvent(pointer("touch", 21, 20));
			root.dispatchEvent(Object.assign(new Event("touchstart"), { touches: [{ radiusX: 10, radiusY: 10 }] }));
		},
		penDown: () => void root.dispatchEvent(pointer("pen", 9, 1)),
		blur: () => contentDOM.blur(),
		destroy: () => {
			live.delete(overlay);
			overlay.destroy();
		},
	};
}

const keyboardRows = () => formatInlinePenTrace().split("\n").filter((l) => l.includes("keyboard at pen-down"));

describe("A1 mobile app, pen mode on: a finger does not lift the keyboard hold", () => {
	it("A1 no stroke yet: the hold is on from mount, and a finger at radius 10 on the text leaves inputmode none", () => {
		const e = editor({ mobile: true });
		expect(e.mounted(), "premise: the overlay mounted").toBe(true);
		expect(e.inputmode(), "no hold at mount").toBe("none");
		e.finger();
		expect(e.inputmode()).toBe("none");
	});

	it("A1 after a stroke and a blur: a finger at radius 10 on the text leaves inputmode none", () => {
		const e = editor({ mobile: true });
		e.penDown();
		e.blur();
		e.finger();
		expect(e.inputmode()).toBe("none");
	});
});

describe("A2 Keyboard mode gives the editor its own inputmode back at the flip", () => {
	it("A2 the strip's Keyboard button: the value before is back, and a finger tap does not set none", () => {
		const e = editor({ mobile: true, prior: "text" });
		expect(e.inputmode(), "premise: pen mode holds the keyboard").toBe("none");
		// The strip runs the pen-input command, then asks for the keyboard (MobileToolsBuild.ts:202, :464).
		expect(togglePenInput(host), "premise: the flip turned pen input off").toBe(false);
		setKeyboardFocus(e.view, true);
		expect(e.inputmode()).toBe("text");
		e.finger();
		expect(e.inputmode()).toBe("text");
	});

	it("A2 the Pen on / off command: the editor's own value is back before any contact, and a finger tap does not set none", () => {
		const e = editor({ mobile: true });
		expect(e.inputmode(), "premise: pen mode holds the keyboard").toBe("none");
		markToolPicked();
		expect(penOnOff(host), "premise: the command turned the pen off").toBe(false);
		expect(e.inputmode(), "the command left the hold on until a contact").toBeNull();
		e.finger();
		expect(e.inputmode()).toBeNull();
	});
});

describe("A3 pen mode on again puts none back at the flip", () => {
	it("A3 the strip's nib tap out of Keyboard mode: pen ink on with no flip refresh, then the strip's blur: none at once, and a finger leaves it", () => {
		const e = editor({ mobile: true });
		togglePenInput(host);
		setKeyboardFocus(e.view, true);
		expect(e.inputmode(), "premise: Keyboard mode gave it back").toBeNull();
		// MobileToolsBuild.ts:236-238: the nib tap writes pen ink on directly (no afterFlip), then the strip's focus call.
		setPenInk(true);
		expect(e.inputmode(), "premise: pen ink on alone placed no hold").toBeNull();
		setKeyboardFocus(e.view, false);
		expect(e.inputmode()).toBe("none");
		e.finger();
		expect(e.inputmode()).toBe("none");
	});

	it("A3 the Pen on / off command: none at once, before any contact, and a finger leaves it", () => {
		const e = editor({ mobile: true });
		markToolPicked();
		penOnOff(host);
		expect(e.inputmode(), "premise: the command gave it back").toBeNull();
		expect(penOnOff(host), "premise: the command turned the pen on").toBe(true);
		expect(e.inputmode()).toBe("none");
		e.finger();
		expect(e.inputmode()).toBe("none");
	});
});

describe("A4 desktop unchanged: the hold is the pen-down's, and a finger or a blur lifts it", () => {
	it("A4 no hold from mount, the flip or pen on; a pen-down places it; a finger with no pen near lifts it", () => {
		const e = editor({ mobile: false });
		expect(e.mounted(), "premise: the overlay mounted").toBe(true);
		expect(e.inputmode(), "a hold at mount on desktop").toBeNull();
		refreshPenToolsAll();
		setKeyboardFocus(e.view, false);
		expect(e.inputmode(), "a hold from the flip on desktop").toBeNull();
		e.finger();
		expect(e.inputmode()).toBeNull();
		e.penDown();
		expect(e.inputmode()).toBe("none");
		e.finger();
		expect(e.inputmode()).toBeNull();
	});

	it("A4 a blur lifts it", () => {
		const e = editor({ mobile: false });
		e.penDown();
		expect(e.inputmode()).toBe("none");
		e.blur();
		expect(e.inputmode()).toBeNull();
	});
});

describe("A5 the first pen contact turns the hold on", () => {
	it("A5 pen ink on, no pen seen yet: the pen path's latch and strip call put the hold on", () => {
		const e = editor({ mobile: true, penSeen: false });
		expect(e.inputmode(), "premise: no pen seen, no hold").toBeNull();
		// InkOverlayPenPath.ts:333-335, the overlay's own calls at a pen's first contact.
		markPenHardwareSeen();
		e.overlay.ensurePenTools();
		expect(e.inputmode()).toBe("none");
		e.finger();
		expect(e.inputmode()).toBe("none");
	});

	it("A5 pen ink off, no pen seen yet: the router's auto pen-on, then the pen path, put the hold on", () => {
		setPenInk(false);
		const e = editor({ mobile: true, penSeen: false });
		expect(e.inputmode(), "premise: pen ink off, no hold").toBeNull();
		// InlinePenRouterInput.ts:460, then InkOverlayPenPath.ts:333-335.
		setPenInk(true);
		markPenHardwareSeen();
		e.overlay.ensurePenTools();
		expect(e.inputmode()).toBe("none");
	});
});

describe("A6 the overlay going away gives the editor its inputmode back", () => {
	it("A6 mobile app, pen mode on: destroy puts back the value before", () => {
		const e = editor({ mobile: true, prior: "text" });
		expect(e.inputmode(), "premise: pen mode holds the keyboard").toBe("none");
		e.destroy();
		expect(e.inputmode()).toBe("text");
	});
});

describe("A7 mobile app, no pen ever on this device: no hold, a tap types as today", () => {
	it("A7 latch false: no hold at mount or the flip, a finger tap leaves the value, and a pen-down's row says mobile app", () => {
		setDiagnosticsEnabled(true);
		const e = editor({ mobile: true, penSeen: false });
		expect(e.mounted(), "premise: the overlay mounted").toBe(true);
		expect(e.inputmode()).toBeNull();
		refreshPenToolsAll();
		e.finger();
		expect(e.inputmode()).toBeNull();
		e.penDown();
		expect(e.inputmode()).toBeNull();
		expect(keyboardRows().at(-1)).toContain('inputmode before=(unset) after=(unset), hold=no (mobile app)');
	});
});

describe("A8 mobile app, an editor the overlay is not mounted on: no hold", () => {
	it("A8 no file (a Canvas card): no hold at the flip, a finger tap leaves the value, and a pen-down's row says mobile app", () => {
		setDiagnosticsEnabled(true);
		const e = editor({ mobile: true, file: false });
		expect(e.mounted(), "premise: the overlay did not mount").toBe(false);
		refreshPenToolsAll();
		e.finger();
		expect(e.inputmode()).toBeNull();
		e.penDown();
		expect(e.inputmode()).toBeNull();
		expect(keyboardRows().at(-1)).toContain('inputmode before=(unset) after=(unset), hold=no (mobile app)');
	});

	it("A8 a mounted overlay that unmounts gives the value before back, and the flip does not put the hold on again", () => {
		const e = editor({ mobile: true, prior: "text" });
		expect(e.inputmode(), "premise: pen mode holds the keyboard").toBe("none");
		e.overlay.unmount();
		expect(e.mounted(), "premise: the overlay unmounted").toBe(false);
		expect(e.inputmode()).toBe("text");
		refreshPenToolsAll();
		e.finger();
		expect(e.inputmode()).toBe("text");
	});
});

/** Counts inputmode writes on the editor from here on: set and remove both. */
function inputmodeWrites(content: { setAttribute(k: string, v: string): void; removeAttribute(k: string): void }): () => number {
	const set = vi.spyOn(content, "setAttribute");
	const remove = vi.spyOn(content, "removeAttribute");
	return () => [...set.mock.calls, ...remove.mock.calls].filter(([k]) => k === "inputmode").length;
}

describe("A9 ensurePenTools with nothing changed writes no inputmode", () => {
	it("A9 mobile app, pen mode holding the keyboard: 50 calls, zero writes, the hold still on", () => {
		const e = editor({ mobile: true });
		expect(e.inputmode(), "premise: pen mode holds the keyboard").toBe("none");
		const writes = inputmodeWrites(e.view.contentDOM);
		for (let i = 0; i < 50; i++) e.overlay.ensurePenTools();
		expect(writes()).toBe(0);
		expect(e.inputmode()).toBe("none");
		setKeyboardFocus(e.view, true);
		expect(writes(), "premise: the counter sees Keyboard mode's give-back").toBe(1);
	});

	it("A9 mobile app, no pen ever on this device: 50 calls, zero writes, no hold", () => {
		const e = editor({ mobile: true, penSeen: false, prior: "text" });
		expect(e.inputmode(), "premise: no hold").toBe("text");
		const writes = inputmodeWrites(e.view.contentDOM);
		for (let i = 0; i < 50; i++) e.overlay.ensurePenTools();
		expect(writes()).toBe(0);
		expect(e.inputmode()).toBe("text");
	});
});

describe("A10 mobile app, pen mode on, the toolbar set off: no hold, and the toolbar back on puts it back", () => {
	it("A10 Toolbar on / off to off: a finger tap leaves inputmode unset; back on: none", () => {
		const e = editor({ mobile: true });
		expect(e.inputmode(), "premise: pen mode holds the keyboard").toBe("none");
		// The Toolbar on / off command's two calls (RegisterCommands.ts:329-330).
		setPenToolsMode("hide");
		refreshPenToolsAll();
		e.finger();
		expect(e.inputmode()).toBeNull();
		setPenToolsMode("show");
		refreshPenToolsAll();
		expect(e.inputmode()).toBe("none");
	});
});
