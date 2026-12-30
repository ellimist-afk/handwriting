import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import {
	captureInlinePenTrace,
	clearInlinePenTrace,
	InlinePenCallbacks,
	InlinePenRouter,
} from "./InlinePenRouter";
import { fakeEl, installFakeWindow } from "../../test/routerHarness";

type WindowAdd = (type: string, fn: (e: Event) => void, opts?: unknown) => void;
const windowPointerDowns: Array<(e: Event) => void> = [];
function windowPointerDown(ev: PointerEvent): void {
	expect(windowPointerDowns.length, "no window pointerdown listener was added").toBeGreaterThan(0);
	for (const fn of windowPointerDowns) fn(ev as unknown as Event);
}

let uninstallWindow: () => void = () => {};
let restoreAdd: () => void = () => {};
beforeAll(() => {
	uninstallWindow = installFakeWindow();
	setDiagnosticsEnabled(true);
	const w = window as unknown as { addEventListener: WindowAdd };
	const add = w.addEventListener;
	w.addEventListener = (type, fn, opts) => {
		if (type === "pointerdown") windowPointerDowns.push(fn);
		add.call(w, type, fn, opts);
	};
	restoreAdd = () => void (w.addEventListener = add);
});
afterAll(() => {
	restoreAdd();
	setDiagnosticsEnabled(false);
	uninstallWindow();
});
afterEach(() => {
	clearInlinePenTrace();
	windowPointerDowns.length = 0;
});

function noopCallbacks(): InlinePenCallbacks {
	return {
		onPenDown: () => {},
		onPenHover: () => {},
		onPenLeave: () => {},
		onPinch: () => {},
		onPenRaw: () => {},
		onPenMove: () => {},
		onPenUp: () => {},
	};
}

function windowPenDown(hit: unknown): PointerEvent {
	return {
		type: "pointerdown",
		pointerType: "pen",
		pointerId: 9,
		buttons: 1,
		button: 0,
		pressure: 0.5,
		clientX: 40,
		clientY: 40,
		tiltX: 0,
		tiltY: 0,
		timeStamp: 1,
		target: hit,
		composedPath: () => [hit],
		preventDefault: () => {},
		stopPropagation: () => {},
	} as unknown as PointerEvent;
}

describe("InlinePenRouter window mirror: describeChrome (Slice 1)", () => {
	it("a scroller-missing pen down folds describeChrome's return into the trace line", () => {
		const scrollEl = fakeEl();
		const hitTarget = fakeEl();
		let seenTarget: unknown;
		const cb: InlinePenCallbacks = {
			...noopCallbacks(),
			describeChrome: (target) => {
				seenTarget = target;
				return "STUB-CHROME-STATE is-inking=false strip-part=pill";
			},
		};
		const router = new InlinePenRouter(
			scrollEl as unknown as HTMLElement,
			scrollEl as unknown as HTMLElement,
			cb
		);

		windowPointerDown(windowPenDown(hitTarget));

		const events = captureInlinePenTrace({}).events;
		const line = events.find((e) => e.type === "window-pointerdown");
		expect(line).toBeDefined();
		expect(line!.note).toContain("does NOT include a Handwriting editor scroller");
		expect(line!.note).toContain("STUB-CHROME-STATE is-inking=false strip-part=pill");
		expect(seenTarget).toBe(hitTarget);

		router.dispose();
	});

	it("does not call describeChrome when the composed path DOES include the scroller", () => {
		const scrollEl = fakeEl();
		let called = false;
		const cb: InlinePenCallbacks = {
			...noopCallbacks(),
			describeChrome: () => {
				called = true;
				return "should never appear";
			},
		};
		const router = new InlinePenRouter(
			scrollEl as unknown as HTMLElement,
			scrollEl as unknown as HTMLElement,
			cb
		);

		windowPointerDown(windowPenDown(scrollEl));

		const events = captureInlinePenTrace({}).events;
		const line = events.find((e) => e.type === "window-pointerdown");
		expect(line).toBeDefined();
		expect(line!.note).toContain("includes a Handwriting editor scroller");
		expect(line!.note).not.toContain("should never appear");
		expect(called).toBe(false);

		router.dispose();
	});

	it("a router whose overlay leaves describeChrome undefined (the pdf surface) adds nothing extra", () => {
		const scrollEl = fakeEl();
		const hitTarget = fakeEl();
		const router = new InlinePenRouter(
			scrollEl as unknown as HTMLElement,
			scrollEl as unknown as HTMLElement,
			noopCallbacks()
		);

		windowPointerDown(windowPenDown(hitTarget));

		const events = captureInlinePenTrace({}).events;
		const line = events.find((e) => e.type === "window-pointerdown");
		expect(line).toBeDefined();
		expect(line!.note).toBe(
			"PAGE RECEIVED IT; composed path does NOT include a Handwriting editor scroller"
		);

		router.dispose();
	});
});
