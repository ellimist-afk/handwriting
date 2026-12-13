/**
 * A pen leaving hover range changes nothing on a PDF pane: the PDF router's palm gate still holds, so a radius 20 contact
 * that lands 251 ms after a lift, with a hover at +36 and a leave at +45, is still swallowed on a device that learned the
 * wide line, where with the pen away it is let through. The real controller binds the real router and shield; the lift and
 * the hover are set on the router's own gate, the leave goes through the router's own listener.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeWindow, penEvent } from "../../test/routerHarness";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;
class FakeWheelEvent {
	constructor(type: string, init: Record<string, unknown>) {
		Object.assign(this, { type }, init);
	}
}
g["WheelEvent"] ??= FakeWheelEvent;
g["HTMLElement"] ??= class {};
const HTMLEl = g["HTMLElement"] as { prototype: object };

import { PdfInkController } from "./PdfInkController";
import * as ShieldModule from "../input/PalmShield";
import { palmRadiusTrustworthy } from "../input/PalmShield";
import type { InlinePenRouter } from "../inline/InlinePenRouter";

type Listener = (ev: unknown) => void;
type Touch = { identifier: number; clientX: number; clientY: number; radiusX: number; radiusY: number };

const WIN_NAV = {
	userAgent:
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) obsidian/1.12.3 Chrome/132.0.0.0 Electron/34.0.0 Safari/537.36",
	platform: "Win32",
	maxTouchPoints: 10,
};

interface Rig {
	controller: PdfInkController;
	router: InlinePenRouter;
	/** Returns the event: `defaultPrevented` is true when the router at the window or the shield swallowed it. */
	touchStart: (t: Touch) => { defaultPrevented: boolean };
	pointer: (ev: PointerEvent) => void;
	shield: { rejected: number };
}

// The PDF scroller rig of src/input/PalmShieldPdfPinch.test.ts, with a pointer path to the router's own listeners.
function buildRig(): Rig {
	const winListeners = new Map<string, Listener[]>();
	const elListeners = new Map<string, Listener[]>();
	const add = (m: Map<string, Listener[]>) => (type: string, fn: Listener) => {
		const l = m.get(type) ?? [];
		l.push(fn);
		m.set(type, l);
	};
	const remove = (m: Map<string, Listener[]>) => (type: string, fn: Listener) => {
		const l = m.get(type) ?? [];
		const i = l.indexOf(fn);
		if (i >= 0) l.splice(i, 1);
	};
	const win: Record<string, unknown> = {
		devicePixelRatio: 1,
		navigator: WIN_NAV,
		addEventListener: add(winListeners),
		removeEventListener: remove(winListeners),
		setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
		clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
		requestAnimationFrame: (fn: () => void) => setTimeout(fn, 16),
		cancelAnimationFrame: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
		getComputedStyle: () => ({
			position: "relative",
			getPropertyValue: (p: string) => (p === "--scale-factor" ? "1" : ""),
		}),
	};
	const content = Object.setPrototypeOf({ setCssStyles: () => {} }, HTMLEl.prototype);
	const page = Object.setPrototypeOf(
		{
			tagName: "DIV",
			className: "page",
			parentElement: null,
			getAttribute: (n: string) => (n === "data-page-number" ? "1" : null),
			getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 1500, width: 1000, height: 1500 }),
		},
		HTMLEl.prototype
	);
	const classes = new Set<string>();
	const scroller: Record<string, unknown> = {
		style: { touchAction: "" },
		scrollLeft: 0,
		scrollTop: 0,
		ownerDocument: { defaultView: win },
		setCssStyles(s: { touchAction?: string }) {
			if (s.touchAction !== undefined) (this.style as { touchAction: string }).touchAction = s.touchAction;
		},
		classList: {
			add: (c: string) => void classes.add(c),
			remove: (c: string) => void classes.delete(c),
			contains: (c: string) => classes.has(c),
			toggle: (c: string, on?: boolean) => {
				const want = on ?? !classes.has(c);
				if (want) classes.add(c);
				else classes.delete(c);
				return want;
			},
		},
		addEventListener: add(elListeners),
		removeEventListener: remove(elListeners),
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0 }),
		setPointerCapture() {},
		releasePointerCapture() {},
		querySelector: (sel: string) => {
			if (sel === ".pdfViewer") return content;
			if (sel.startsWith("div.page")) return page;
			return null;
		},
		querySelectorAll: (sel: string) => (sel.startsWith("div.page") ? [page] : []),
		dispatchEvent: () => true,
		createDiv: () => ({
			setAttribute: () => {},
			remove: () => {},
			classList: { add: () => {}, remove: () => {}, toggle: () => {} },
			setCssStyles: () => {},
		}),
	};
	scroller.contains = (n: unknown) => n === scroller || n === content || n === page;

	const controller = new PdfInkController(
		{} as HTMLElement,
		win as unknown as Window,
		() => [],
		() => "doc-1",
		() => [],
		() => {}
	);
	(controller as unknown as { bindTo(el: unknown): void }).bindTo(scroller);

	const dispatch = (type: string, ev: Record<string, unknown>) => {
		let stopped = false;
		let immediate = false;
		Object.assign(ev, {
			stopPropagation() {
				stopped = true;
			},
			stopImmediatePropagation() {
				stopped = true;
				immediate = true;
			},
		});
		for (const fn of (winListeners.get(type) ?? []).slice()) {
			if (immediate) break;
			fn(ev);
		}
		if (stopped) return;
		for (const fn of (elListeners.get(type) ?? []).slice()) {
			if (immediate) break;
			fn(ev);
		}
	};
	const priv = controller as unknown as { router: InlinePenRouter; palmShield: { rejected: number } };
	return {
		controller,
		router: priv.router,
		touchStart: (t) => {
			const ev = {
				type: "touchstart",
				target: content,
				changedTouches: [t],
				touches: [t],
				cancelable: true,
				defaultPrevented: false,
				preventDefault() {
					this.defaultPrevented = true;
				},
			};
			dispatch("touchstart", ev);
			return ev;
		},
		pointer: (ev) => dispatch(ev.type, ev as unknown as Record<string, unknown>),
		shield: priv.palmShield,
	};
}

type LineStore = { load(key: string): unknown; save(key: string, value: string): void };
const lineApi = ShieldModule as unknown as { setPalmLineStore: (s: LineStore | null) => void };
/** A device that learned the wide line. */
const wideStore = (): LineStore => {
	const backing = new Map<string, unknown>([["handwriting-device-palm-line", "40"]]);
	return { load: (k) => (backing.has(k) ? backing.get(k) : null), save: (k, v) => void backing.set(k, v) };
};

/** A contact of radius 20: over line 16, under the wide line. */
const twenty = (id: number): Touch => ({ identifier: id, clientX: 400, clientY: 300, radiusX: 20, radiusY: 20 });

describe("a pen leaving hover range on a PDF pane", () => {
	let clock = 1000;
	let undo: () => void = () => {};
	const rigs: Rig[] = [];
	const fresh = (): Rig => {
		const rig = buildRig();
		rigs.push(rig);
		return rig;
	};
	beforeAll(() => {
		undo = installFakeWindow();
	});
	afterAll(() => undo());
	beforeEach(() => {
		vi.useFakeTimers();
		clock = 1000;
		vi.spyOn(performance, "now").mockImplementation(() => clock);
		lineApi.setPalmLineStore(wideStore());
	});
	afterEach(() => {
		for (const rig of rigs.splice(0)) rig.router.dispose();
		lineApi.setPalmLineStore(null);
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	it("control: lift, hover, leave, then a radius 20 contact at +251 ms is swallowed, as with no leave", () => {
		expect(palmRadiusTrustworthy(WIN_NAV), "premise: the shield attaches on this platform").toBe(true);

		const plain = fresh();
		plain.router.gate.penStrokeStarted();
		plain.router.gate.penStrokeEnded(clock);
		clock += 600;
		const away = plain.touchStart(twenty(31));
		expect(away.defaultPrevented, "premise: on the wide line with the pen away, radius 20 is let through").toBe(false);
		expect(plain.shield.rejected, "premise: the shield let it through").toBe(0);

		const rig = fresh();
		const lift = clock;
		rig.router.gate.penStrokeStarted();
		rig.router.gate.penStrokeEnded(lift);
		clock = lift + 36;
		rig.router.gate.penHoverSeen(clock);
		clock = lift + 45;
		rig.pointer(
			Object.assign(penEvent("pointerleave", clock, { pointerType: "pen", pointerId: 9, x: 240, y: 220, pressure: 0, buttons: 0 }), {
				relatedTarget: null,
			})
		);
		clock = lift + 251;
		expect(rig.router.gate.blocksNewTouch(clock), "the PDF gate still holds after the leave").toBe(true);
		const landed = rig.touchStart(twenty(32));
		expect(landed.defaultPrevented, "radius 20 at +251 ms after the leave is swallowed").toBe(true);
	});
});
