import { Platform } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeEl, recorder } from "../../test/routerHarness";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { InkOverlayPlugin, refreshPenToolsAll } from "./InkOverlay";
import { focusClaimedPenEditor, setKeyboardFocus } from "./InlineFocus";
import { InlinePenRouter, type InlinePenCallbacks } from "./InlinePenRouter";
import { clearInlinePenTrace, formatInlinePenTrace } from "./InlinePenRouterTrace";
import { RigDocument, RigEl } from "./mountRig.test.util";
import { clearToolPicked, markToolPicked } from "./MouseInk";
import { penOnOff, type PenCommandHost } from "./PenCommand";
import { penInkEnabled, resetPenInkForTest, setPenInk } from "./PenInk";
import { markPenHardwareSeen, resetPenToolsForTest, restorePenHardwareEverSeen, setPenToolsMode } from "./PenToolsMode";

type Overlay = { container: unknown; ensurePenTools(): void; unmount(): void; destroy(): void };

const POLICY = "virtualkeyboardpolicy";
const was = { mobile: Platform.isMobileApp, android: Platform.isAndroidApp, ios: Platform.isIosApp };
const live = new Set<Overlay>();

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
	Platform.isMobileApp = was.mobile;
	Platform.isAndroidApp = was.android;
	Platform.isIosApp = was.ios;
	clearToolPicked();
	resetPenInkForTest();
	resetPenToolsForTest();
	setDiagnosticsEnabled(false);
	clearInlinePenTrace();
	vi.restoreAllMocks();
});

function listening<T extends object>(el: T): T & EventTarget & { blur(): void } {
	const t = new EventTarget();
	return Object.assign(el, {
		addEventListener: t.addEventListener.bind(t),
		removeEventListener: t.removeEventListener.bind(t),
		dispatchEvent: t.dispatchEvent.bind(t),
		blur: () => void t.dispatchEvent(new Event("blur")),
	});
}

type Device = "android" | "ipad" | "desktop";

function editor(opts: { device: Device; toolbar: "show" | "hide"; prior?: string; priorPolicy?: string; penSeen?: boolean }) {
	Platform.isMobileApp = opts.device !== "desktop";
	Platform.isAndroidApp = opts.device === "android";
	Platform.isIosApp = opts.device === "ipad";
	if (opts.penSeen ?? true) restorePenHardwareEverSeen();
	setPenToolsMode(opts.toolbar);
	const doc = new RigDocument();
	const root = listening(new RigEl("div", doc, "markdown-source-view cm-editor"));
	const scrollDOM = root.createDiv({ cls: "cm-scroller" });
	const contentDOM = listening(scrollDOM.createDiv({ cls: "cm-content" }));
	if (opts.prior !== undefined) contentDOM.setAttribute("inputmode", opts.prior);
	if (opts.priorPolicy !== undefined) contentDOM.setAttribute(POLICY, opts.priorPolicy);
	let focused = false;
	const view = {
		dom: root,
		scrollDOM,
		contentDOM,
		get hasFocus() {
			return focused;
		},
		focus: () => void (focused = true),
		state: { field: () => ({ file: { path: "palm-k.md" }, editor: {} }), selection: { main: { empty: true, from: 0, to: 0, anchor: 0, head: 0 } } },
		dispatch: () => {},
	};
	const overlay = new InkOverlayPlugin(view as never) as unknown as Overlay;
	live.add(overlay);
	const pointer = (pointerType: string, pointerId: number, size: number) =>
		Object.assign(new Event("pointerdown"), { pointerType, pointerId, width: size, height: size, button: 0, buttons: 1, pressure: 0.5, clientX: 200, clientY: 300 });
	const gate = vi.spyOn(InlinePenRouter, "rootGateBlocksNewTouch");
	const touch = (swallowed: boolean) => {
		gate.mockReturnValue(swallowed);
		root.dispatchEvent(pointer("touch", 21, 20));
		root.dispatchEvent(Object.assign(new Event("touchstart"), { touches: [{ radiusX: 10, radiusY: 10 }] }));
	};
	return {
		view,
		overlay,
		gate,
		mounted: () => overlay.container !== null,
		inputmode: () => contentDOM.getAttribute("inputmode"),
		policy: () => contentDOM.getAttribute(POLICY),
		setAttr: (k: string, v: string) => contentDOM.setAttribute(k, v),
		palm: () => touch(true),
		finger: () => touch(false),
		penDown: () => void root.dispatchEvent(pointer("pen", 9, 1)),
		blur: () => contentDOM.blur(),
		destroy: () => {
			live.delete(overlay);
			overlay.destroy();
		},
	};
}

type Rig = ReturnType<typeof editor>;

function writesOf(e: Rig, key: string): () => number {
	const content = e.view.contentDOM;
	const set = vi.spyOn(content, "setAttribute");
	const remove = vi.spyOn(content, "removeAttribute");
	return () => [...set.mock.calls, ...remove.mock.calls].filter(([k]) => k === key).length;
}

const keyboardRows = () => formatInlinePenTrace().split("\n").filter((l) => l.includes("keyboard at pen-down"));

describe("H1 mobile app, toolbar hidden: a pen-down holds the keyboard, and a touch the palm gate swallows keeps it held", () => {
	it("H1 no hold at mount; after a pen-down, a swallowed touch leaves inputmode none", () => {
		const e = editor({ device: "android", toolbar: "hide" });
		expect(e.mounted(), "premise: the overlay mounted").toBe(true);
		expect(e.inputmode(), "a hold at mount with the toolbar hidden").toBeNull();
		e.penDown();
		expect(e.inputmode(), "the pen-down placed no hold").toBe("none");
		e.palm();
		expect(e.gate, "premise: the hold asked the palm gate").toHaveBeenCalled();
		expect(e.inputmode()).toBe("none");
	});
});

describe("H2 mobile app, toolbar hidden: a finger the palm gate lets through gives the keyboard back", () => {
	it("H2 after a pen-down, a finger puts the editor's own inputmode and policy back, so its focus types", () => {
		const e = editor({ device: "android", toolbar: "hide", prior: "text", priorPolicy: "auto" });
		e.penDown();
		expect(e.inputmode(), "premise: the pen-down placed the hold").toBe("none");
		e.finger();
		expect(e.inputmode()).toBe("text");
		expect(e.policy()).toBe("auto");
		e.view.focus();
		expect(e.view.hasFocus, "premise: the editor took focus").toBe(true);
		expect(e.inputmode(), "focus after the finger is held").toBe("text");
		expect(e.policy(), "focus after the finger is held").toBe("auto");
	});
});

const ways: Record<string, (e: Rig) => void> = {
	blur: (e) => e.blur(),
	"a finger tap": (e) => e.finger(),
	"Keyboard mode": (e) => {
		const focus = e.view.focus;
		let atFocus: string | null | undefined;
		e.view.focus = () => {
			atFocus = e.policy();
			focus();
		};
		setKeyboardFocus(e.view, true);
		expect(atFocus, "the policy at Keyboard mode's focus call").toBe("auto");
	},
	"pen ink off": (e) => {
		markToolPicked();
		expect(penOnOff(host), "premise: the command turned the pen off").toBe(false);
	},
	unmount: (e) => {
		e.overlay.unmount();
		expect(e.mounted(), "premise: the overlay unmounted").toBe(false);
	},
	"the overlay going away": (e) => e.destroy(),
};

describe("H3 Android app, toolbar hidden: the policy is manual while held, and every way out puts the value before back", () => {
	for (const [way, run] of Object.entries(ways)) {
		it(`H3 ${way}`, () => {
			const e = editor({ device: "android", toolbar: "hide", prior: "text", priorPolicy: "auto" });
			e.penDown();
			expect(e.policy(), "the policy while held").toBe("manual");
			run(e);
			expect(e.policy()).toBe("auto");
			expect(e.inputmode()).toBe("text");
		});
	}
});

describe("H3 Android app, toolbar shown: the pen-mode hold sets the policy too, and every way out of it puts the value before back", () => {
	for (const way of ["Keyboard mode", "pen ink off", "unmount", "the overlay going away"]) {
		it(`H3 shown, ${way}`, () => {
			const e = editor({ device: "android", toolbar: "show", prior: "text", priorPolicy: "auto" });
			expect(e.policy(), "the policy while held from mount").toBe("manual");
			ways[way]!(e);
			expect(e.policy()).toBe("auto");
			expect(e.inputmode()).toBe("text");
		});
	}
});

describe("H4 Android app: a value someone else wrote while held is theirs", () => {
	it("H4 the policy changed meanwhile stays as they set it", () => {
		const e = editor({ device: "android", toolbar: "hide" });
		e.penDown();
		expect(e.policy(), "premise: the policy while held").toBe("manual");
		e.setAttr(POLICY, "auto");
		e.blur();
		expect(e.policy()).toBe("auto");
		expect(e.inputmode()).toBeNull();
	});

	it("H4 inputmode changed meanwhile stays as they set it, and the policy still comes back", () => {
		const e = editor({ device: "android", toolbar: "hide" });
		e.penDown();
		expect(e.policy(), "premise: the policy while held").toBe("manual");
		e.setAttr("inputmode", "text");
		e.blur();
		expect(e.inputmode()).toBe("text");
		expect(e.policy(), "a stale manual left behind").toBeNull();
	});
});

describe("H5 Android app: the pen-down trace row names the policy", () => {
	it("H5 toolbar hidden, a pen-down: the row gives the policy before and after", () => {
		setDiagnosticsEnabled(true);
		const e = editor({ device: "android", toolbar: "hide" });
		e.penDown();
		expect(keyboardRows().at(-1)).toContain('inputmode before=(unset) after="none", hold=placed, policy before=(unset) after="manual"');
	});
});

describe("H6 mobile app, toolbar hidden: refreshing the toolbar does not drop the pen-down hold", () => {
	it("H6 50 ensurePenTools calls after a pen-down: zero inputmode writes, the hold still on", () => {
		const e = editor({ device: "android", toolbar: "hide" });
		e.penDown();
		expect(e.inputmode(), "premise: the pen-down placed the hold").toBe("none");
		const writes = writesOf(e, "inputmode");
		for (let i = 0; i < 50; i++) e.overlay.ensurePenTools();
		expect(writes()).toBe(0);
		expect(e.inputmode()).toBe("none");
	});
});

describe("H7 not the Android app: the policy is never written", () => {
	it("H7 iPad, toolbar shown: the pen-mode hold, Keyboard mode and a finger write no policy", () => {
		const e = editor({ device: "ipad", toolbar: "show" });
		const writes = writesOf(e, POLICY);
		expect(e.inputmode(), "premise: the pen-mode hold is on").toBe("none");
		setKeyboardFocus(e.view, true);
		setKeyboardFocus(e.view, false);
		e.finger();
		e.destroy();
		expect(writes()).toBe(0);
		expect(e.policy()).toBeNull();
	});

	it("H7 desktop: a pen-down, a finger and a blur write no policy, and the trace row names none", () => {
		setDiagnosticsEnabled(true);
		const e = editor({ device: "desktop", toolbar: "show" });
		const writes = writesOf(e, POLICY);
		e.penDown();
		expect(e.inputmode(), "premise: the pen-down placed the hold").toBe("none");
		e.finger();
		e.penDown();
		e.blur();
		expect(writes()).toBe(0);
		expect(e.policy()).toBeNull();
		expect(keyboardRows().at(-1)).not.toContain("policy");
	});
});

describe("H8 iPad, toolbar hidden: a pen-down holds the keyboard, and the policy is untouched", () => {
	it("H8 after a pen-down inputmode is none, a swallowed touch keeps it, and no policy is written", () => {
		const e = editor({ device: "ipad", toolbar: "hide" });
		const writes = writesOf(e, POLICY);
		e.penDown();
		expect(e.inputmode()).toBe("none");
		e.palm();
		expect(e.inputmode()).toBe("none");
		e.finger();
		expect(e.inputmode()).toBeNull();
		expect(writes()).toBe(0);
	});
});

describe("H9 the toolbar setting flipped while a hold is on swaps the hold's kind at once", () => {
	it("H9 shown to hidden: the pen-mode hold becomes the pen-down kind, held, and a finger lifts it", () => {
		const e = editor({ device: "android", toolbar: "show", prior: "text", priorPolicy: "auto" });
		expect(e.inputmode(), "premise: the pen-mode hold is on").toBe("none");
		setPenToolsMode("hide");
		refreshPenToolsAll();
		expect(e.inputmode(), "the hold at the flip").toBe("none");
		expect(e.policy(), "the policy at the flip").toBe("manual");
		e.palm();
		expect(e.inputmode(), "a swallowed touch").toBe("none");
		e.finger();
		expect(e.inputmode()).toBe("text");
		expect(e.policy()).toBe("auto");
	});

	it("H9 hidden to shown: the pen-down hold becomes the pen-mode kind, so a finger and a blur leave it", () => {
		const e = editor({ device: "android", toolbar: "hide", prior: "text", priorPolicy: "auto" });
		e.penDown();
		setPenToolsMode("show");
		refreshPenToolsAll();
		expect(e.inputmode(), "the hold at the flip").toBe("none");
		e.finger();
		e.blur();
		expect(e.inputmode()).toBe("none");
		expect(e.policy()).toBe("manual");
		setKeyboardFocus(e.view, true);
		expect(e.inputmode()).toBe("text");
		expect(e.policy()).toBe("auto");
	});

	it("H9 hidden to shown, then unmount: the values from before the first hold come back, never none or manual", () => {
		const e = editor({ device: "android", toolbar: "hide", prior: "text", priorPolicy: "auto" });
		e.penDown();
		setPenToolsMode("show");
		refreshPenToolsAll();
		expect(e.policy(), "the policy at the flip").toBe("manual");
		e.overlay.unmount();
		expect(e.mounted(), "premise: the overlay unmounted").toBe(false);
		expect(e.inputmode()).toBe("text");
		expect(e.policy()).toBe("auto");
	});
});

describe("H10 the first pen-down ever, toolbar hidden: no pen seen yet does not skip the hold", () => {
	it("H10 no pen seen: the first pen-down holds the keyboard, and the pen path's own first-contact calls keep it", () => {
		const e = editor({ device: "android", toolbar: "hide", penSeen: false, prior: "text", priorPolicy: "auto" });
		expect(e.mounted(), "premise: the overlay mounted").toBe(true);
		expect(e.inputmode(), "a hold before any pen").toBe("text");
		e.penDown();
		expect(e.inputmode()).toBe("none");
		expect(e.policy()).toBe("manual");
		markPenHardwareSeen();
		e.overlay.ensurePenTools();
		expect(e.inputmode(), "the first-contact refresh dropped the hold").toBe("none");
		e.palm();
		expect(e.inputmode(), "a swallowed touch").toBe("none");
		e.finger();
		expect(e.inputmode()).toBe("text");
		expect(e.policy()).toBe("auto");
	});
});

function routed(e: Rig, tip = true) {
	const el = fakeEl();
	let claimed = 0;
	const cb: InlinePenCallbacks = {
		...recorder().cb,
		onPenDown: () => {
			claimed++;
			focusClaimedPenEditor(e.view as never, Platform.isMobileApp);
			if (!tip) return;
			markPenHardwareSeen();
			e.overlay.ensurePenTools();
		},
		penOff: () => !penInkEnabled(),
	};
	const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement, cb);
	const root = e.view.dom;
	root.addEventListener("pointerdown", (ev) => {
		if ((ev as PointerEvent).pointerType === "pen") el.handlers.get("pointerdown")?.(ev);
	});
	const pen = (eraser: boolean) =>
		Object.assign(new Event("pointerdown"), { pointerType: "pen", pointerId: 9, isPrimary: true, button: eraser ? 5 : 0, buttons: eraser ? 32 : 1, pressure: 0.5, clientX: 200, clientY: 300, tiltX: 0, tiltY: 0, width: 1, height: 1 });
	return {
		penDown: () => void root.dispatchEvent(pen(false)),
		eraserDown: () => void root.dispatchEvent(pen(true)),
		claimed: () => claimed,
		dispose: () => router.dispose(),
	};
}

describe("H11 the first pen ever with pen ink off, toolbar hidden: the pen-down that turns pen ink on holds the keyboard", () => {
	it("H11 through the router: pen ink goes on, the pen-down is claimed, and the hold is on with the policy when it ends", () => {
		setPenInk(false);
		const e = editor({ device: "android", toolbar: "hide", penSeen: false, prior: "text", priorPolicy: "auto" });
		const r = routed(e);
		try {
			expect(e.mounted(), "premise: the overlay mounted").toBe(true);
			r.penDown();
			expect(penInkEnabled(), "premise: the router turned pen ink on").toBe(true);
			expect(r.claimed(), "premise: the router claimed the pen-down").toBe(1);
			expect(e.inputmode(), "no hold when the pen-down ended").toBe("none");
			expect(e.policy()).toBe("manual");
			e.palm();
			expect(e.inputmode(), "a swallowed touch").toBe("none");
			e.finger();
			expect(e.inputmode()).toBe("text");
			expect(e.policy()).toBe("auto");
		} finally {
			r.dispose();
		}
	});
	it("H11 control, a pen seen and pen ink off: the router hands the pen-down back, pen ink stays off, and no hold goes on", () => {
		setPenInk(false);
		const e = editor({ device: "android", toolbar: "hide", penSeen: true, prior: "text", priorPolicy: "auto" });
		const r = routed(e);
		try {
			expect(e.mounted(), "premise: the overlay mounted").toBe(true);
			r.penDown();
			expect(penInkEnabled(), "premise: pen ink stayed off").toBe(false);
			expect(r.claimed(), "premise: the router handed the pen-down back").toBe(0);
			expect(e.inputmode()).toBe("text");
			expect(e.policy()).toBe("auto");
		} finally {
			r.dispose();
		}
	});
	it("H11 eraser end, a branch with no strip refresh after the claim: the claim's own hold is the pen-down kind, so a finger gives the keyboard back", () => {
		setPenInk(false);
		const e = editor({ device: "android", toolbar: "hide", penSeen: false, prior: "text", priorPolicy: "auto" });
		const r = routed(e, false);
		try {
			expect(e.mounted(), "premise: the overlay mounted").toBe(true);
			r.eraserDown();
			expect(penInkEnabled(), "premise: the router turned pen ink on").toBe(true);
			expect(r.claimed(), "premise: the router claimed the eraser end").toBe(1);
			expect(e.inputmode(), "no hold when the pen-down ended").toBe("none");
			expect(e.policy()).toBe("manual");
			e.palm();
			expect(e.inputmode(), "a swallowed touch").toBe("none");
			e.finger();
			expect(e.inputmode(), "a finger the palm gate let through left the keyboard held").toBe("text");
			expect(e.policy()).toBe("auto");
		} finally {
			r.dispose();
		}
	});
});
