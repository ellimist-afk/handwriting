import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { releaseTipModes, setPenReticle } from "./InkOverlay";
import { type InlinePenCallbacks, InlinePenRouter } from "./InlinePenRouter";
import { PEN_HOVER_CLASS } from "./PenCursor";
import { setMouseInk } from "./MouseInk";
import { fakeEl, installFakeWindow } from "../../test/routerHarness";
import { type MountedOverlay, type RigEl, mountOverlay } from "./mountRig.test.util";

let restore: () => void;
beforeAll(() => {
	restore = installFakeWindow();
});
afterAll(() => restore());

beforeEach(() => {
	setPenReticle(true);
	releaseTipModes();
});
afterEach(() => {
	setPenReticle(true);
	releaseTipModes();
});

interface Overlay {
	showPenCursor(s: unknown, pointerType?: string): void;
	hoverWatchdog: unknown;
	penCursorShown: boolean;
}
interface Router {
	cb: InlinePenCallbacks;
	activePenId: number | null;
	activeIsPen: boolean;
}

function recordWrites(el: RigEl): string[] {
	const writes: string[] = [];
	const set = el.classes;
	const add = set.add.bind(set);
	const del = set.delete.bind(set);
	set.add = (c: string) => {
		if (!set.has(c)) writes.push(`add ${c}`);
		return add(c);
	};
	set.delete = (c: string) => {
		if (set.has(c)) writes.push(`remove ${c}`);
		return del(c);
	};
	const css = el.setCssStyles.bind(el);
	el.setCssStyles = (s: Record<string, string>) => {
		writes.push(`style ${JSON.stringify(s)}`);
		css(s);
	};
	return writes;
}

function paneA(): { m: MountedOverlay; o: Overlay; router: Router; writes: string[] } {
	const m = mountOverlay("issue53-hand-on-glass.md");
	const writes = recordWrites(m.scrollDOM);
	return { m, o: m.o as unknown as Overlay, router: m.o.router as unknown as Router, writes };
}

function paneB(): { router: InlinePenRouter; fire(ev: PointerEvent): void } {
	const el = fakeEl();
	const noop = (): void => undefined;
	const cb: InlinePenCallbacks = {
		onPenDown: noop, onPenHover: noop, onPenLeave: noop, onPinch: noop, onPenRaw: noop, onPenMove: noop, onPenUp: noop,
	};
	const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement, cb);
	return {
		router,
		fire: (ev) => {
			const h = el.handlers.get(ev.type);
			if (!h) throw new Error(`router registered no handler for ${ev.type}`);
			h(ev);
		},
	};
}

function touchDown(pointerId: number, x: number, y: number): PointerEvent {
	return {
		type: "pointerdown", pointerType: "touch", pointerId, isPrimary: true, clientX: x, clientY: y, pressure: 0.5,
		buttons: 1, button: 0, timeStamp: 0, tiltX: 0, tiltY: 0, width: 0, height: 0,
		preventDefault: () => {}, stopPropagation: () => {},
	} as unknown as PointerEvent;
}

const HOVER = { x: 40, y: 40, pressure: 0, timestamp: 0, tiltX: 0, tiltY: 0 };

describe("issue 53: a hand landing in another pane leaves this scroller alone while the pen is down here", () => {
	it("this pane's own stand-down, called in contact, changes no class or style on the scroller", () => {
		const a = paneA();
		try {
			a.o.showPenCursor(HOVER, "pen");
			expect(a.m.scrollDOM.classes.has(PEN_HOVER_CLASS), "precondition: the hover put the class on").toBe(true);
			const before = a.writes.length;
			a.router.activePenId = 7;
			a.router.activeIsPen = true;
			a.router.cb.onHandOnGlass?.();
			expect(a.writes.slice(before), "the scroller was written during the pen contact").toEqual([]);
			expect(a.o.hoverWatchdog, "the watchdog that hides the pen after the contact was stood down in contact").not.toBe(null);
		} finally {
			a.router.activePenId = null;
			a.router.activeIsPen = false;
			a.m.destroy();
		}
	});

	it("a palm landing in the next pane while the pen writes here changes no class or style on this scroller", () => {
		const a = paneA();
		const b = paneB();
		try {
			a.o.showPenCursor(HOVER, "pen");
			const before = a.writes.length;
			a.router.activePenId = 7;
			a.router.activeIsPen = true;
			b.fire(touchDown(2, 120, 300));
			expect(a.writes.slice(before), "a palm in the next pane wrote this scroller during the pen contact").toEqual([]);
		} finally {
			a.router.activePenId = null;
			a.router.activeIsPen = false;
			b.router.dispose();
			a.m.destroy();
		}
	});

	it("a palm in the next pane while the pen writes here still stands down a mouse ring parked over that pane", () => {
		const b = paneA();
		let a: ReturnType<typeof paneA> | null = null;
		setMouseInk(true);
		try {
			b.o.showPenCursor(HOVER, "mouse");
			expect(b.m.scrollDOM.classes.has(PEN_HOVER_CLASS), "precondition: the mouse ring put the class on").toBe(true);
			a = paneA();
			a.router.activePenId = 7;
			a.router.activeIsPen = true;
			b.router.cb.onHandOnGlass?.();
			expect(b.m.scrollDOM.classes.has(PEN_HOVER_CLASS), "the mouse ring under the palm was left up").toBe(false);
		} finally {
			setMouseInk(false);
			if (a) {
				a.router.activePenId = null;
				a.router.activeIsPen = false;
				a.m.destroy();
			}
			b.m.destroy();
		}
	});

	it("control: with no pen down, a finger landing in the next pane still stands this pane's reticle down", () => {
		const a = paneA();
		const b = paneB();
		try {
			a.o.showPenCursor(HOVER, "pen");
			expect(a.m.scrollDOM.classes.has(PEN_HOVER_CLASS), "precondition: the hover put the class on").toBe(true);
			b.fire(touchDown(2, 120, 300));
			expect(a.o.penCursorShown, "a finger in the next pane no longer stands this one down").toBe(false);
			expect(a.m.scrollDOM.classes.has(PEN_HOVER_CLASS), "the finger took the class off with a pen's ring").toBe(true);
		} finally {
			b.router.dispose();
			a.m.destroy();
		}
	});
});
