import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { InkOverlayPlugin, inlineInk, releaseTipModes } from "./InkOverlay";
import { InkStroke } from "../ink/Stroke";
import { DEFAULT_PEN } from "../ink/PenStyle";
import type { PenSample } from "../input/PointerRouter";

const PATH = "cold-page.md";
const AT = { x: 120, y: 90 };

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

function sample(x: number, y: number): PenSample {
	return { x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
}

function eraserDown(x: number, y: number): PointerEvent {
	return {
		clientX: x,
		clientY: y,
		buttons: 32,
		button: 5,
		pointerType: "pen",
	} as unknown as PointerEvent;
}

interface Proto {
	penDown(this: unknown, s: PenSample, ev: PointerEvent): void;
}

const proto = InkOverlayPlugin.prototype as unknown as Proto;

interface Rig {
	overlay: Record<string, unknown>;
	eraserStyle: Record<string, unknown>;
	destroy(): void;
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

function makeRig(): Rig {
	const eraserStyle: Record<string, unknown> = { display: "none" };
	const win = {
		setTimeout: () => 1,
		clearTimeout: noop,
		getComputedStyle: () => ({ position: "relative", fontSize: "16px" }),
		cancelAnimationFrame: noop,
		requestAnimationFrame: () => 1,
		devicePixelRatio: 1,
		matchMedia: () => ({ addEventListener: noop, removeEventListener: noop }),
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
			classList: { add: noop, remove: noop },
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
	overlay.penCursorEl = null;
	overlay.filePath = (): string => PATH;

	return {
		overlay,
		eraserStyle,
		destroy: () => (overlay as unknown as { destroy(): void }).destroy(),
	};
}

function idsInStore(): string[] {
	return inlineInk.strokes(PATH).map((s) => s.id);
}

function eraserContact(rig: Rig, at: { x: number; y: number }): void {
	proto.penDown.call(rig.overlay, sample(at.x, at.y), eraserDown(at.x, at.y));
}

describe("the eraser end, on a page this overlay has never drawn on", () => {
	beforeEach(() => {
		releaseTipModes();
		inlineInk.applyRemove(PATH, idsInStore());
	});

	afterEach(() => {
		releaseTipModes();
	});

	it("erases ink the store already held, with no stroke drawn this session", () => {
		inlineInk.applyAdd(PATH, [sidecarStroke("sidecar", AT)]);
		const rig = makeRig();
		try {
			eraserContact(rig, AT);

			expect(rig.eraserStyle.display, "no reticle: the eraser branch never ran").toBe("block");
			expect(rig.overlay.mode).toBe("erase");
			expect(idsInStore(), "the cold page did not erase").toEqual([]);
		} finally {
			rig.destroy();
		}
	});

	it("goes blind when its first contact lands before the page's ink does", () => {
		const rig = makeRig();
		try {
			eraserContact(rig, AT);
			expect(rig.eraserStyle.display).toBe("block");
			expect(
				rig.overlay.indexDirty,
				"precondition: the empty rebuild is what leaves the flag down"
			).toBe(false);

			inlineInk.applyAdd(PATH, [sidecarStroke("sidecar", AT)]);

			eraserContact(rig, AT);

			expect(rig.eraserStyle.display).toBe("block");
			expect((rig.overlay.eraseFrom as InkStroke[]).map((s) => s.id)).toEqual(["sidecar"]);
			expect(idsInStore(), "the stale index let the eraser through").toEqual(["sidecar"]);
		} finally {
			rig.destroy();
		}
	});

	it("and the load's own repaint request is what takes that answer back", () => {
		const rig = makeRig();
		try {
			eraserContact(rig, AT);
			inlineInk.applyAdd(PATH, [sidecarStroke("sidecar", AT)]);
			expect(idsInStore()).toEqual(["sidecar"]);

			(rig.overlay as unknown as { scheduleRepaint(via?: string): void }).scheduleRepaint();
			expect(rig.overlay.indexDirty, "the load's repaint did not dirty the index").toBe(true);

			eraserContact(rig, AT);

			expect(idsInStore(), "a re-dirtied index still could not find the ink").toEqual([]);
		} finally {
			rig.destroy();
		}
	});
});
