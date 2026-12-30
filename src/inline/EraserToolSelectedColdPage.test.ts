import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
	InkOverlayPlugin,
	inlineInk,
	releaseTipModes,
	setInlineEraserMode,
} from "./InkOverlay";
import { ERASER_CURSOR_CLASS } from "./PenCursor";
import { InlinePenCallbacks, InlinePenRouter } from "./InlinePenRouter";
import { penInkEnabled, resetPenInkForTest, setPenInk } from "./PenInk";
import { clearToolPicked, setMouseInk } from "./MouseInk";
import {
	deviceHasNeverSeenAPen,
	markPenHardwareSeen,
	markPenSeen,
	penSeenThisSession,
	resetPenToolsForTest,
} from "./PenToolsMode";
import { InkStroke } from "../ink/Stroke";
import { DEFAULT_PEN } from "../ink/PenStyle";
import type { PenSample } from "../input/PointerRouter";
import { fakeEl, installFakeWindow } from "../../test/routerHarness";
import { hideReticle, reticleShown } from "../testUtils/ReticleShown";

const PATH = "eraser-tool-cold-page.md";
const AT = { x: 120, y: 90 };

let uninstallWindow: () => void = () => {};
beforeAll(() => {
	uninstallWindow = installFakeWindow();
});
afterAll(() => {
	uninstallWindow();
});

function sidecarStroke(id: string, at: { x: number; y: number }): InkStroke {
	return {
		id,
		tool: "pen",
		color: DEFAULT_PEN.color,
		width: DEFAULT_PEN.baseWidth,
		points: [
			{ x: at.x, y: at.y, pressure: 0.5, t: 0 },
			{ x: at.x + 10, y: at.y, pressure: 0.5, t: 8 },
		],
		bbox: { x: at.x, y: at.y, width: 10, height: 0 },
		createdAt: 0,
	};
}

function tipEvent(type: string, x: number, y: number, ts: number, over: Partial<Record<string, unknown>> = {}): PointerEvent {
	return {
		type,
		pointerType: "pen",
		pointerId: 7,
		isPrimary: true,
		clientX: x,
		clientY: y,
		pressure: 0.5,
		buttons: 1,
		button: 0,
		timeStamp: ts,
		tiltX: 0,
		tiltY: 0,
		width: 0,
		height: 0,
		preventDefault: () => undefined,
		stopPropagation: () => undefined,
		...over,
	} as unknown as PointerEvent;
}

function hoverEvent(x: number, y: number, ts: number): PointerEvent {
	return tipEvent("pointermove", x, y, ts, { pressure: 0, buttons: 0 });
}

function mouseEvent(type: string, x: number, y: number, ts: number): PointerEvent {
	return tipEvent(type, x, y, ts, { pointerType: "mouse", pointerId: 1, pressure: 0.5 });
}

const noop = (): void => undefined;

function fakeRect(left: number, top: number, width: number, height: number): DOMRect {
	return {
		left,
		top,
		width,
		height,
		right: left + width,
		bottom: top + height,
	} as DOMRect;
}

interface Proto {
	penDown(this: unknown, s: PenSample, ev: PointerEvent): void;
	showPenCursor(this: unknown, s: PenSample, pointerType?: string): void;
}
const proto = InkOverlayPlugin.prototype as unknown as Proto;

interface Rig {
	overlay: Record<string, unknown>;
	router: InlinePenRouter;
	fire(ev: PointerEvent): void;
	ringClasses: Set<string>;
	ringStyle: Record<string, unknown>;
	eraserStyle: Record<string, unknown>;
	downs: number[];
	destroy(): void;
}

function makeRig(): Rig {
	const eraserStyle: Record<string, unknown> = { display: "none" };
	const ringStyle: Record<string, unknown> = { display: "none" };
	const ringClasses = new Set<string>();
	const win = {
		setTimeout: () => 1,
		clearTimeout: noop,
		getComputedStyle: () => ({ position: "relative", fontSize: "16px" }),
		cancelAnimationFrame: noop,
		requestAnimationFrame: () => 1,
		devicePixelRatio: 1,
		matchMedia: () => ({ addEventListener: noop, removeEventListener: noop }),
		addEventListener: noop,
		removeEventListener: noop,
	};
	const view = {
		dom: {
			parentElement: { setCssStyles: noop },
			ownerDocument: { defaultView: win },
			style: { removeProperty: noop },
			setCssStyles: noop,
		},
		hasFocus: true,
		focus: noop,
		documentTop: 0,
		scaleX: 1,
		scaleY: 1,
		contentDOM: {
			getBoundingClientRect: () => fakeRect(0, 0, 800, 2000),
			querySelector: () => null,
			querySelectorAll: () => [],
			children: [],
			firstElementChild: null,
		},
		scrollDOM: {
			addEventListener: noop,
			removeEventListener: noop,
			classList: { add: noop, remove: noop, contains: () => false },
			setCssStyles: noop,
			style: { removeProperty: noop },
			scrollLeft: 0,
			scrollTop: 0,
			scrollWidth: 800,
			scrollHeight: 2000,
			clientWidth: 800,
			clientHeight: 600,
		},
		state: { field: () => undefined },
	};

	const overlay = new InkOverlayPlugin(view as never) as unknown as Record<string, unknown>;
	overlay.container = {
		getBoundingClientRect: () => fakeRect(0, 0, 800, 600),
		offsetWidth: 800,
		offsetHeight: 600,
		remove: noop,
	};
	overlay.eraserEl = {
		setAttribute: noop,
		setCssStyles: (s: Record<string, unknown>) => Object.assign(eraserStyle, s),
	};
	overlay.penCursorEl = {
		setAttribute: noop,
		classList: {
			add: (c: string) => void ringClasses.add(c),
			remove: (c: string) => void ringClasses.delete(c),
			contains: (c: string) => ringClasses.has(c),
		},
		setCssStyles: (s: Record<string, unknown>) => Object.assign(ringStyle, s),
	};
	overlay.filePath = (): string => PATH;
	overlay.ensurePenTools = noop;

	const el = fakeEl();
	const downs: number[] = [];
	const cb: InlinePenCallbacks = {
		onPenDown: (s, ev) => {
			downs.push(s.x);
			proto.penDown.call(overlay, s, ev);
		},
		onPenHover: (s, pt) => proto.showPenCursor.call(overlay, s, pt),
		onPenLeave: noop,
		onPinch: noop,
		onPenRaw: noop,
		onPenMove: noop,
		onPenUp: noop,
		penOff: () => !penInkEnabled(),
	};
	const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement, cb);

	return {
		overlay,
		router,
		fire: (ev: PointerEvent) => {
			const h = el.handlers.get(ev.type);
			if (!h) throw new Error(`router registered no handler for ${ev.type}`);
			h(ev);
		},
		ringClasses,
		ringStyle,
		eraserStyle,
		downs,
		destroy: () => {
			router.dispose();
			(overlay as unknown as { destroy(): void }).destroy();
		},
	};
}

function idsInStore(): string[] {
	return inlineInk.strokes(PATH).map((s) => s.id);
}

function freshSession(): void {
	releaseTipModes();
	resetPenToolsForTest();
	resetPenInkForTest();
	clearToolPicked();
	setMouseInk(false);
	inlineInk.applyRemove(PATH, idsInStore());
}

describe("the eraser TOOL, first contact of the session, ink already on the page", () => {
	beforeEach(freshSession);
	afterEach(freshSession);

	it("erases on a PLAIN TIP contact driven through the real router", () => {
		markPenSeen();
		setInlineEraserMode(true);
		inlineInk.applyAdd(PATH, [sidecarStroke("sidecar", AT)]);

		const rig = makeRig();
		try {
			rig.fire(tipEvent("pointerdown", AT.x, AT.y, 100));

			expect(rig.downs, "the router refused the contact").toEqual([AT.x]);
			expect(rig.overlay.mode, "the tool did not make the tip an eraser").toBe("erase");
			expect(rig.eraserStyle.display, "no in-gesture reticle: the erase branch never ran").toBe(
				"block"
			);
			expect(idsInStore(), "the eraser tool did not erase on a cold page").toEqual([]);
		} finally {
			rig.destroy();
		}
	});

	it("wears the eraser ring on HOVER ALONE, so a reticle is not evidence of a contact", () => {
		markPenSeen();
		setInlineEraserMode(true);
		inlineInk.applyAdd(PATH, [sidecarStroke("sidecar", AT)]);

		const rig = makeRig();
		try {
			rig.fire(hoverEvent(AT.x, AT.y, 100));

			expect(rig.downs, "a hover must never claim a contact").toEqual([]);
			expect(
				rig.ringClasses.has(ERASER_CURSOR_CLASS),
				"the hover ring did not take the eraser look"
			).toBe(true);
			expect(reticleShown(rig.ringStyle)).toBe(true);
			expect(idsInStore()).toEqual(["sidecar"]);
			expect(rig.eraserStyle.display, "the in-gesture reticle must stay down").toBe("none");
		} finally {
			rig.destroy();
		}
	});

	it("keyboard mode on a device that has never held a pen does not even refuse", () => {
		markPenSeen();
		setInlineEraserMode(true);
		inlineInk.applyAdd(PATH, [sidecarStroke("sidecar", AT)]);
		expect(penInkEnabled(), "pen input must default on, or this test proves nothing").toBe(true);
		setPenInk(false);
		expect(deviceHasNeverSeenAPen()).toBe(true);

		const rig = makeRig();
		try {
			rig.fire(tipEvent("pointerdown", AT.x, AT.y, 100));
			expect(rig.downs, "the addendum-3 flip did not let the contact in").toEqual([AT.x]);
			expect(penInkEnabled(), "the contact should have turned pen input back on").toBe(true);
			expect(idsInStore(), "the let-in contact still had to erase").toEqual([]);
		} finally {
			rig.destroy();
		}
	});

	it("keyboard mode DOES refuse once a pen has been held - and takes the hover ring with it", () => {
		markPenHardwareSeen();
		setInlineEraserMode(true);
		inlineInk.applyAdd(PATH, [sidecarStroke("sidecar", AT)]);
		setPenInk(false);

		const rig = makeRig();
		try {
			rig.fire(tipEvent("pointerdown", AT.x, AT.y, 100));
			expect(rig.downs, "keyboard mode must hand the contact back").toEqual([]);
			expect(idsInStore()).toEqual(["sidecar"]);
			rig.fire(hoverEvent(AT.x + 4, AT.y + 4, 110));
			expect(reticleShown(rig.ringStyle), "pen off must paint no hover ring").toBe(false);
			expect(rig.ringClasses.has(ERASER_CURSOR_CLASS)).toBe(false);
		} finally {
			rig.destroy();
		}
	});

	it("refuses a second contact while one is still live - and a first contact has none", () => {
		markPenSeen();
		setInlineEraserMode(true);
		inlineInk.applyAdd(PATH, [sidecarStroke("a", AT), sidecarStroke("b", { x: 400, y: 300 })]);

		const rig = makeRig();
		try {
			rig.fire(tipEvent("pointerdown", AT.x, AT.y, 100));
			expect(idsInStore()).toEqual(["b"]);
			rig.fire(tipEvent("pointerdown", 400, 300, 110, { pointerId: 9 }));
			expect(rig.downs.length, "the second contact must be ignored").toBe(1);
			expect(idsInStore(), "the ignored contact must not erase").toEqual(["b"]);
			hideReticle(rig.ringStyle);
			rig.fire(hoverEvent(400, 300, 120));
			expect(reticleShown(rig.ringStyle), "a live stroke must paint no hover ring").toBe(false);
		} finally {
			rig.destroy();
		}
	});
});

describe("the selected eraser tool makes a mouse click an erase gesture", () => {
	beforeEach(freshSession);
	afterEach(freshSession);

	it("a left-click erases through the real router once the tool armed the mouse", () => {
		setMouseInk(true);
		markPenSeen();
		setInlineEraserMode(true);
		inlineInk.applyAdd(PATH, [sidecarStroke("sidecar", AT)]);

		const rig = makeRig();
		try {
			rig.fire(mouseEvent("pointerdown", AT.x, AT.y, 100));
			expect(rig.downs, "the mouse contact was not claimed").toEqual([AT.x]);
			expect(rig.overlay.mode).toBe("erase");
			expect(idsInStore(), "the mouse did not run the erase gesture").toEqual([]);
		} finally {
			rig.destroy();
		}
	});

	it("and that click caches an empty index when it lands before the page's ink does", () => {
		setMouseInk(true);
		markPenSeen();
		setInlineEraserMode(true);
		const rig = makeRig();
		try {
			expect(rig.overlay.indexDirty, "the index must start dirty").toBe(true);
			rig.fire(mouseEvent("pointerdown", AT.x, AT.y, 100));
			expect(
				rig.overlay.indexDirty,
				"the empty rebuild should have left the flag down"
			).toBe(false);
		} finally {
			rig.destroy();
		}
	});
});

describe("how the eraser tool is reached when no pen has been seen", () => {
	beforeEach(freshSession);
	afterEach(freshSession);

	it("the strip cannot be the route: it is not on screen until a pen is seen", () => {
		expect(penSeenThisSession()).toBe(false);
	});

	it("a hover is enough to raise it, and that is the fresh vault's route to the button", () => {
		const rig = makeRig();
		try {
			rig.fire(hoverEvent(AT.x, AT.y, 100));
			expect(penSeenThisSession()).toBe(true);
		} finally {
			rig.destroy();
		}
	});
});
