/** Two fingertips on a PDF start a pinch through the real shield and bridge, at the radii a Windows tablet reports. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeWindow } from "../../test/routerHarness";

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

import { PdfInkController } from "../pdf/PdfInkController";
import * as ShieldModule from "./PalmShield";
import { isAppleTouchPlatform, palmRadiusTrustworthy } from "./PalmShield";
import onloadSource from "../PluginOnload.ts?raw";
import shieldSource from "./PalmShield.ts?raw";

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
	wheels: Array<{ deltaY: number; ctrlKey: boolean }>;
	styles: Record<string, string>;
	scale: () => number;
	fire: (
		type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
		changed: Touch[],
		touches: Touch[]
	) => { defaultPrevented: boolean; stoppedAtWindow: boolean };
	shield: { rejected: number };
	bridge: { bridged: number };
}

// The same PDF scroller rig as src/pdf/CX5PalmPinch.test.ts: the controller binds the real shield and bridge to it.
function buildRig(nav = WIN_NAV): Rig {
	let viewerScale = 1;
	const wheels: Array<{ deltaY: number; ctrlKey: boolean }> = [];
	const styles: Record<string, string> = {};
	const winListeners = new Map<string, Listener[]>();
	const elListeners = new Map<string, Listener[]>();

	const win: Record<string, unknown> = {
		devicePixelRatio: 1,
		navigator: nav,
		addEventListener: (type: string, fn: Listener) => {
			const l = winListeners.get(type) ?? [];
			l.push(fn);
			winListeners.set(type, l);
		},
		removeEventListener: (type: string, fn: Listener) => {
			const l = winListeners.get(type) ?? [];
			const i = l.indexOf(fn);
			if (i >= 0) l.splice(i, 1);
		},
		setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
		clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
		requestAnimationFrame: (fn: () => void) => setTimeout(fn, 16),
		cancelAnimationFrame: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
		getComputedStyle: () => ({
			position: "relative",
			getPropertyValue: (p: string) => (p === "--scale-factor" ? String(viewerScale) : ""),
		}),
	};

	const content = Object.setPrototypeOf(
		{
			setCssStyles: (s: Record<string, string>) => Object.assign(styles, s),
		},
		HTMLEl.prototype
	);
	const page = Object.setPrototypeOf(
		{
			tagName: "DIV",
			className: "page",
			parentElement: null,
			getAttribute: (n: string) => (n === "data-page-number" ? "1" : null),
			getBoundingClientRect: () => ({
				left: 0,
				top: 0,
				right: 1000 * viewerScale,
				bottom: 1500 * viewerScale,
				width: 1000 * viewerScale,
				height: 1500 * viewerScale,
			}),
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
		addEventListener: (type: string, fn: Listener) => {
			const l = elListeners.get(type) ?? [];
			l.push(fn);
			elListeners.set(type, l);
		},
		removeEventListener: (type: string, fn: Listener) => {
			const l = elListeners.get(type) ?? [];
			const i = l.indexOf(fn);
			if (i >= 0) l.splice(i, 1);
		},
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0 }),
		setPointerCapture() {},
		releasePointerCapture() {},
		querySelector: (sel: string) => {
			if (sel === ".pdfViewer") return content;
			if (sel.startsWith("div.page")) return page;
			return null;
		},
		querySelectorAll: (sel: string) => (sel.startsWith("div.page") ? [page] : []),
		dispatchEvent: (e: { type?: string; ctrlKey?: boolean; deltaY?: number }) => {
			if (e.type === "wheel") {
				wheels.push({ deltaY: e.deltaY ?? 0, ctrlKey: !!e.ctrlKey });
				if (e.ctrlKey && typeof e.deltaY === "number") viewerScale *= Math.exp(-e.deltaY * 0.0035);
			}
			return true;
		},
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

	const fire: Rig["fire"] = (type, changed, touches) => {
		let stopped = false;
		let immediate = false;
		const ev = {
			type,
			target: content,
			changedTouches: changed,
			touches,
			cancelable: true,
			defaultPrevented: false,
			preventDefault() {
				this.defaultPrevented = true;
			},
			stopPropagation() {
				stopped = true;
			},
			stopImmediatePropagation() {
				stopped = true;
				immediate = true;
			},
		};
		for (const fn of (winListeners.get(type) ?? []).slice()) {
			if (immediate) break;
			fn(ev);
		}
		const stoppedAtWindow = stopped;
		if (!stopped) {
			for (const fn of (elListeners.get(type) ?? []).slice()) {
				if (immediate) break;
				fn(ev);
			}
		}
		return { defaultPrevented: ev.defaultPrevented, stoppedAtWindow };
	};

	const priv = controller as unknown as {
		palmShield: { rejected: number };
		pinchBridge: { bridged: number };
	};
	return {
		controller,
		wheels,
		styles,
		scale: () => viewerScale,
		fire,
		shield: priv.palmShield,
		bridge: priv.pinchBridge,
	};
}

type Radii = [number, number];
const touch = (id: number, x: number, y: number, [rx, ry]: Radii): Touch => ({
	identifier: id,
	clientX: x,
	clientY: y,
	radiusX: rx,
	radiusY: ry,
});

// One device record's four two-finger tries, radii as reported (radiusX, radiusY) for finger 1 and finger 2.
const WIDE_TRIES: Array<[Radii, Radii]> = [
	[[22, 21.75], [21.25, 21.25]],
	[[31.5, 32], [21.25, 31.75]],
	[[31.5, 32], [22, 21.25]],
	[[21.25, 21], [11, 21.5]],
];

/** Finger 1 lands, finger 2 lands, both spread 100 -> 200 px, finger 2 lifts. */
function pinch(rig: Rig, r1: Radii, r2: Radii) {
	const a0 = touch(2, 350, 300, r1);
	const b0 = touch(3, 450, 300, r2);
	const first = rig.fire("touchstart", [a0], [a0]);
	const second = rig.fire("touchstart", [b0], [a0, b0]);
	const bridged = rig.bridge.bridged;
	const a1 = touch(2, 300, 300, r1);
	const b1 = touch(3, 500, 300, r2);
	rig.fire("touchmove", [a1, b1], [a1, b1]);
	const transform = rig.styles["transform"] ?? "";
	rig.fire("touchend", [b1], [a1]);
	vi.advanceTimersByTime(300);
	return {
		reachedScroller: !first.stoppedAtWindow && !second.stoppedAtWindow,
		bridged,
		transform,
		ctrlWheels: rig.wheels.filter((w) => w.ctrlKey).length,
		scale: rig.scale(),
		swallowed: rig.shield.rejected,
	};
}

type LineStore = { load(key: string): unknown; save(key: string, value: string): void };
const lineApi = ShieldModule as unknown as { setPalmLineStore?: (s: LineStore | null) => void };
const useLineStore = (s: LineStore | null): void => lineApi.setPalmLineStore?.(s);
const LINE_KEY = "handwriting-device-palm-line";

/** A device's own store: one backing map survives a restart; every save is logged. */
function deviceStore(backing = new Map<string, unknown>()) {
	const saves: Array<[string, string]> = [];
	const store: LineStore = {
		load: (k) => (backing.has(k) ? backing.get(k) : null),
		save: (k, v) => {
			saves.push([k, v]);
			backing.set(k, v);
		},
	};
	return { backing, saves, store };
}

/** A device that has already learned the wide line, kept in its own store. */
const learnedStore = () => deviceStore(new Map<string, unknown>([[LINE_KEY, "40"]]));

describe("PDF pinch with fingertip radii a Windows tablet reports", () => {
	let uninstallWindow: () => void = () => {};
	beforeAll(() => {
		uninstallWindow = installFakeWindow();
	});
	afterAll(() => uninstallWindow());

	const rigs: Rig[] = [];
	const fresh = (): Rig => {
		const rig = buildRig();
		rigs.push(rig);
		return rig;
	};
	beforeEach(() => {
		vi.useFakeTimers();
		// The device has learned its line, through the store the plugin registers at load; learning is its own cell below.
		useLineStore(learnedStore().store);
	});
	afterEach(() => {
		for (const rig of rigs.splice(0)) {
			(rig.controller as unknown as { router: { dispose(): void } | null }).router?.dispose();
		}
		useLineStore(null);
		vi.useRealTimers();
	});

	it("two fingertips reported at 21-32 px start a pinch on a PDF", () => {
		expect(palmRadiusTrustworthy(WIN_NAV), "precondition: the shield attaches on this platform").toBe(true);
		expect(isAppleTouchPlatform(WIN_NAV), "precondition: the bridge attaches on this platform").toBe(false);
		WIDE_TRIES.forEach(([r1, r2], i) => {
			const rig = fresh();
			expect(rig.controller.idle, "precondition: no pen gesture holds the pane").toBe(true);
			const got = pinch(rig, r1, r2);
			const label = `try ${i + 1}, radii ${r1.join("x")} + ${r2.join("x")} (shield swallowed ${got.swallowed})`;
			expect(got.reachedScroller, `${label}: precondition: both touchstarts reached the scroller`).toBe(true);
			expect.soft(got.bridged, `${label}: two fingertips started no pinch`).toBe(1);
			expect.soft(got.transform, `${label}: the PDF did not scale under the fingers`).toBe("scale(2)");
			expect.soft(got.ctrlWheels, `${label}: no zoom was committed at lift`).toBeGreaterThan(0);
			expect.soft(got.scale, `${label}: the viewer scale did not move`).toBeGreaterThan(1);
		});
	});

	it("control: two fingertips reported at 5 px start a pinch on a PDF", () => {
		const rig = fresh();
		expect(rig.controller.idle).toBe(true);
		const got = pinch(rig, [5, 5], [5, 5]);
		expect(got.reachedScroller).toBe(true);
		expect(got.swallowed).toBe(0);
		expect(got.bridged).toBe(1);
		expect(got.transform).toBe("scale(2)");
		expect(got.ctrlWheels).toBeGreaterThan(0);
		expect(got.scale).toBeGreaterThan(1);
	});
});

// ---- the palm line per device ----------------------------------------------

const swallowedNow = (rig: Rig, id: number): boolean =>
	(rig.shield as unknown as { hasSwallowedContact(id: number): boolean }).hasSwallowedContact(id);

const lineOf = (rig: Rig): number | undefined => (rig.shield as unknown as { palmLine?: number }).palmLine;

function gateOf(rig: Rig) {
	return (rig.controller as unknown as {
		router: { gate: { penStrokeStarted(): void; penStrokeEnded(now: number): void } };
	}).router.gate;
}

/** One contact lands and lifts; whether the shield or the window refused it to the viewer. */
function tap(rig: Rig, id: number, r: Radii, x = 400, y = 300): { refused: boolean } {
	const t = touch(id, x, y, r);
	const down = rig.fire("touchstart", [t], [t]);
	rig.fire("touchend", [t], []);
	return { refused: down.defaultPrevented || down.stoppedAtWindow };
}

/** One two-finger pinch, as the deltas it caused on this rig. */
function pinchDelta(rig: Rig, r1: Radii, r2: Radii, ids: [number, number] = [2, 3]) {
	const before = { bridged: rig.bridge.bridged, wheels: rig.wheels.filter((w) => w.ctrlKey).length, scale: rig.scale() };
	const a0 = touch(ids[0], 350, 300, r1);
	const b0 = touch(ids[1], 450, 300, r2);
	rig.fire("touchstart", [a0], [a0]);
	rig.fire("touchstart", [b0], [a0, b0]);
	const bridged = rig.bridge.bridged - before.bridged;
	const a1 = touch(ids[0], 300, 300, r1);
	const b1 = touch(ids[1], 500, 300, r2);
	rig.fire("touchmove", [a1, b1], [a1, b1]);
	const transform = rig.styles["transform"] ?? "";
	rig.fire("touchend", [b1], [a1]);
	rig.fire("touchend", [a1], []);
	vi.advanceTimersByTime(300);
	return {
		bridged,
		transform,
		wheels: rig.wheels.filter((w) => w.ctrlKey).length - before.wheels,
		zoomed: rig.scale() > before.scale,
	};
}

/** A hand rest: two contacts land in one event and lift; whether the event was refused to the viewer. */
function rest(rig: Rig, ids: [number, number], r1: Radii, r2: Radii): { refused: boolean } {
	const a = touch(ids[0], 380, 420, r1);
	const b = touch(ids[1], 430, 470, r2);
	const down = rig.fire("touchstart", [a, b], [a, b]);
	rig.fire("touchend", [a, b], []);
	return { refused: down.defaultPrevented || down.stoppedAtWindow };
}

/** The bug report's palm line row, read through the controller's own report. */
function reportLine(rig: Rig): string {
	const c = rig.controller as unknown as { root: unknown; describe(): string };
	const bare = { querySelectorAll: () => [] };
	c.root = { querySelector: () => bare };
	return c.describe().split("\n").find((l) => l.startsWith("  palm line:")) ?? "(no palm line row)";
}

/** His fingertip radii from the four tries, one contact at a time. */
const hisSize = (i: number): Radii => WIDE_TRIES[i % 4]![i % 2]!;

/** Light landings under 16 px at his device's lowest radius step. */
const LIGHT: Radii[] = [
	[11.25, 11.25],
	[11, 11.25],
];

describe("the PDF palm line per device", () => {
	let uninstallWindow: () => void = () => {};
	beforeAll(() => {
		uninstallWindow = installFakeWindow();
	});
	afterAll(() => uninstallWindow());

	const rigs: Rig[] = [];
	const fresh = (nav = WIN_NAV): Rig => {
		const rig = buildRig(nav);
		rigs.push(rig);
		return rig;
	};
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		for (const rig of rigs.splice(0)) {
			(rig.controller as unknown as { router: { dispose(): void } | null }).router?.dispose();
		}
		useLineStore(null);
		vi.useRealTimers();
	});

	it("no touches seen: the line is 16", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const rig = fresh();
		expect(tap(rig, 1, [20, 20]).refused, "a 20 px contact meets 16").toBe(true);
		expect(tap(rig, 2, [5, 5]).refused, "a 5 px fingertip passes").toBe(false);
		expect(lineOf(rig), "the shield names its line").toBe(16);
		expect(dev.saves).toEqual([]);
	});

	it("his fingertip sizes: from the fifth PDF touch two fingertips pinch, and the device keeps it", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const rig = fresh();
		const [t1, t2, t3, t4] = WIDE_TRIES as [[Radii, Radii], [Radii, Radii], [Radii, Radii], [Radii, Radii]];
		expect(pinchDelta(rig, ...t1).bridged, "touches 1-2 meet 16").toBe(0);
		expect(pinchDelta(rig, ...t2).bridged, "touches 3-4 meet 16").toBe(0);
		const third = pinchDelta(rig, ...t3);
		expect(third.bridged, "touches 5-6: two fingertips start a pinch").toBe(1);
		expect(third.transform).toBe("scale(2)");
		expect(third.wheels).toBeGreaterThan(0);
		expect(third.zoomed).toBe(true);
		expect(pinchDelta(rig, ...t4).bridged, "the next pinch too").toBe(1);
		expect(lineOf(rig)).toBe(40);
		expect(dev.saves, "the line goes to this device's own store, once").toEqual([[LINE_KEY, "40"]]);
	});

	it("same after a restart: the first pinch on a device that learned its line works", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const before = fresh();
		for (let i = 0; i < 4; i++) tap(before, 10 + i, [22, 21.75]);
		expect(lineOf(before)).toBe(40);
		useLineStore(deviceStore(dev.backing).store);
		const after = fresh();
		const got = pinchDelta(after, ...(WIDE_TRIES[1] as [Radii, Radii]));
		expect(got.bridged, "first pinch after the restart").toBe(1);
		expect(got.zoomed).toBe(true);
	});

	it("contacts at 41.75 px or more are swallowed on the wide line, partner too", () => {
		useLineStore(learnedStore().store);
		const rig = fresh();
		// Same event: the hand hit and a fingertip-sized partner.
		const hand = touch(2, 500, 578, [32, 41.75]);
		const partner = touch(3, 560, 505, [21.25, 21.25]);
		const down = rig.fire("touchstart", [hand, partner], [hand, partner]);
		expect(down.defaultPrevented, "the event with the hand hit is refused, partner included").toBe(true);
		expect(swallowedNow(rig, 2), "the hand hit is swallowed").toBe(true);
		rig.fire("touchmove", [touch(2, 450, 578, [32, 41.75]), touch(3, 660, 505, [21.25, 21.25])], [hand, partner]);
		rig.fire("touchend", [hand, partner], []);
		vi.advanceTimersByTime(300);
		expect(rig.bridge.bridged).toBe(0);
		expect(rig.styles["transform"] ?? "").toBe("");
		expect(rig.wheels.filter((w) => w.ctrlKey)).toEqual([]);
		// Partner landing later: still no pinch.
		useLineStore(learnedStore().store);
		const rig2 = fresh();
		const h = touch(4, 500, 578, [42.25, 32]);
		rig2.fire("touchstart", [h], [h]);
		const p = touch(5, 560, 505, [21.25, 21.25]);
		rig2.fire("touchstart", [p], [h, p]);
		rig2.fire("touchmove", [touch(5, 700, 505, [21.25, 21.25])], [h, touch(5, 700, 505, [21.25, 21.25])]);
		rig2.fire("touchend", [p], [h]);
		vi.advanceTimersByTime(300);
		expect(rig2.bridge.bridged).toBe(0);
		expect(rig2.wheels.filter((w) => w.ctrlKey)).toEqual([]);
		// His other hand hits, one at a time.
		([[32, 84.25], [63.25, 32], [53.25, 32.5], [63.25, 42.25]] as Radii[]).forEach((r, i) => {
			expect(tap(rig2, 20 + i, r).refused, `hand hit ${r.join("x")}`).toBe(true);
		});
	});

	it("fingertips 2-10 px, palms 20-40 px: 16 holds", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const rig = fresh();
		const seq: Array<[Radii, boolean]> = [
			[[5, 5], false],
			[[24, 24], true],
			[[30, 30], true],
			[[8, 6], false],
			[[20, 22], true],
			[[38, 38], true],
			[[36, 28], true],
			[[2, 3], false],
			[[24, 24], true],
			[[10, 10], false],
			[[22, 26], true],
			[[40, 40], true],
		];
		seq.forEach(([r, palm], i) => {
			expect(tap(rig, 30 + i, r).refused, `landing ${i + 1} at ${r.join("x")}`).toBe(palm);
		});
		expect(dev.saves).toEqual([]);
	});

	it("after palms alone, 16 is back within six fingertips", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const rig = fresh();
		for (let i = 0; i < 4; i++) tap(rig, 40 + i, [24, 24]);
		expect(lineOf(rig), "four palms: the wide line").toBe(40);
		for (let i = 0; i < 5; i++) expect(tap(rig, 50 + i, [5, 5]).refused).toBe(false);
		expect(lineOf(rig), "five fingertips: still 40").toBe(40);
		expect(tap(rig, 55, [5, 5]).refused).toBe(false);
		expect(lineOf(rig), "the sixth: 16").toBe(16);
		expect(tap(rig, 60, [24, 24]).refused, "a 24 px palm meets 16 again").toBe(true);
		expect(tap(rig, 61, [20, 20]).refused, "a 20 px palm meets 16 again").toBe(true);
	});

	it("one stray touch under 16 keeps his device on the wide line", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const rig = fresh();
		for (let i = 0; i < 4; i++) tap(rig, 70 + i, [31.5, 32]);
		expect(tap(rig, 80, [8, 6]).refused, "the stray itself passes").toBe(false);
		const got = pinchDelta(rig, ...(WIDE_TRIES[0] as [Radii, Radii]));
		expect(got.bridged, "two fingertips still pinch after one stray").toBe(1);
		expect(got.zoomed).toBe(true);
		tap(rig, 81, [9, 9]);
		expect(pinchDelta(rig, ...(WIDE_TRIES[2] as [Radii, Radii])).bridged, "a stray, fingertips, a stray: still wide").toBe(1);
	});

	it("his device on the wide line: five light touches in a row, then one at 16-39 px, keep it wide and the next two fingers pinch", () => {
		const dev = learnedStore();
		useLineStore(dev.store);
		const rig = fresh();
		for (let i = 0; i < 5; i++) expect(tap(rig, 130 + i, LIGHT[i % 2]!).refused, `light touch ${i + 1} passes`).toBe(false);
		expect(lineOf(rig), "five light touches: still 40").toBe(40);
		expect(tap(rig, 140, hisSize(0)).refused, "one of his fingertips passes").toBe(false);
		const got = pinchDelta(rig, ...(WIDE_TRIES[1] as [Radii, Radii]), [141, 142]);
		expect(got.bridged, "the next two fingers pinch").toBe(1);
		expect(got.zoomed).toBe(true);
		for (let i = 0; i < 5; i++) tap(rig, 150 + i, LIGHT[i % 2]!);
		expect(lineOf(rig), "five more light touches: still 40").toBe(40);
		expect(dev.saves, "nothing written").toEqual([]);
	});

	it("his device on the wide line: six light touches in a row mark it small, kept on the device", () => {
		const dev = learnedStore();
		useLineStore(dev.store);
		const rig = fresh();
		for (let i = 0; i < 5; i++) tap(rig, 160 + i, LIGHT[i % 2]!);
		expect(lineOf(rig), "five: still 40").toBe(40);
		expect(dev.saves).toEqual([]);
		expect(tap(rig, 165, LIGHT[1]!).refused, "the sixth itself passes").toBe(false);
		expect(lineOf(rig), "six: 16").toBe(16);
		expect(dev.saves, "the mark goes to this device's own store").toEqual([[LINE_KEY, "16"]]);
		expect(pinchDelta(rig, ...(WIDE_TRIES[0] as [Radii, Radii]), [166, 167]).bridged, "his fingertips meet 16 again").toBe(0);
	});

	it("a device never on the wide line: two light touches in a row mark it small, as before", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const rig = fresh();
		for (let i = 0; i < 3; i++) tap(rig, 170 + i, hisSize(i));
		expect(lineOf(rig), "three at his sizes: not on 40 yet").toBe(16);
		tap(rig, 173, LIGHT[0]!);
		expect(dev.saves, "one light touch is no mark").toEqual([]);
		tap(rig, 174, LIGHT[1]!);
		expect(dev.saves, "two mark it").toEqual([[LINE_KEY, "16"]]);
		expect(tap(rig, 175, [24, 24]).refused, "a 24 px contact meets 16").toBe(true);
	});

	it("one finger scrolls as today", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const narrow = fresh();
		expect(tap(narrow, 1, [5, 5]).refused, "a 5 px finger on a fresh device").toBe(false);
		expect(narrow.bridge.bridged).toBe(0);
		useLineStore(learnedStore().store);
		const wide = fresh();
		expect(tap(wide, 2, [31.5, 32]).refused, "one of his fingertips on a device that learned").toBe(false);
		expect(wide.bridge.bridged).toBe(0);
	});

	it("pen near: touches meet 16 and teach nothing", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const rig = fresh();
		const gate = gateOf(rig);
		gate.penStrokeStarted();
		for (let i = 0; i < 6; i++) expect(tap(rig, 90 + i, [22, 21.75]).refused, `landing ${i + 1} with the pen down`).toBe(true);
		gate.penStrokeEnded(-1e9);
		expect(tap(rig, 99, [21.25, 21.25]).refused, "pen gone: the next 21 px landing still meets 16").toBe(true);
		expect(dev.saves).toEqual([]);
		// A device that learned: with the pen near, a 24 px contact still meets 16.
		useLineStore(learnedStore().store);
		const learned = fresh();
		const g2 = gateOf(learned);
		g2.penStrokeStarted();
		expect(tap(learned, 100, [24, 24]).refused, "pen down on a learned device").toBe(true);
		expect(pinchDelta(learned, ...(WIDE_TRIES[0] as [Radii, Radii]), [101, 102]).bridged, "no pinch with the pen down").toBe(0);
	});

	it("a hand eaten while the pen was down stays down, the pen leaves: a finger beside it is refused", () => {
		const cases: Array<[string, () => LineStore, Radii, Radii]> = [
			["line 16", () => deviceStore().store, [24, 24], [5, 5]],
			["line 40", () => learnedStore().store, [32, 84.25], [21.25, 21.25]],
		];
		cases.forEach(([name, store, handSize, fingerSize], i) => {
			useLineStore(store());
			const rig = fresh();
			const gate = gateOf(rig);
			const handId = 200 + 10 * i;
			const fingerId = handId + 1;
			gate.penStrokeStarted();
			const hand = touch(handId, 500, 578, handSize);
			expect(rig.fire("touchstart", [hand], [hand]).stoppedAtWindow, `${name}: precondition: the hand is eaten at the pen gate`).toBe(true);
			expect(swallowedNow(rig, handId), `${name}: precondition: the shield never saw the hand`).toBe(false);
			gate.penStrokeEnded(-1e9);
			const finger = touch(fingerId, 400, 300, fingerSize);
			const down = rig.fire("touchstart", [finger], [hand, finger]);
			expect(down.stoppedAtWindow, `${name}: precondition: the pen is gone, the window lets the finger through`).toBe(false);
			expect(down.defaultPrevented, `${name}: the finger is refused`).toBe(true);
			const moved = touch(fingerId, 300, 300, fingerSize);
			rig.fire("touchmove", [moved], [hand, moved]);
			rig.fire("touchend", [moved], [hand]);
			rig.fire("touchend", [hand], []);
			vi.advanceTimersByTime(300);
			expect(rig.bridge.bridged, `${name}: no pinch`).toBe(0);
			expect(rig.wheels.filter((w) => w.ctrlKey), `${name}: no zoom`).toEqual([]);
		});
	});

	it("Apple and Android: unchanged, and nothing is stored", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		for (const nav of [
			{ userAgent: "iPad", platform: "MacIntel", maxTouchPoints: 5 },
			{ userAgent: "Android", platform: "Linux", maxTouchPoints: 5 },
		]) {
			const rig = fresh(nav);
			for (let i = 0; i < 6; i++) tap(rig, 110 + i, [24, 24]);
			const got = pinchDelta(rig, [24, 24], [24, 24], [120, 121]);
			expect(rig.shield.rejected).toBe(0);
			expect(got.bridged).toBe(nav.userAgent === "iPad" ? 0 : 1);
		}
		expect(dev.saves).toEqual([]);
	});

	it("a fresh device, first try at his sizes: both fingertips swallowed, no pinch", () => {
		useLineStore(deviceStore().store);
		const rig = fresh();
		const got = pinchDelta(rig, ...(WIDE_TRIES[0] as [Radii, Radii]));
		expect(rig.shield.rejected, "both fingertips swallowed").toBe(2);
		expect(got.bridged).toBe(0);
		expect(got.transform).toBe("");
		expect(got.wheels).toBe(0);
		expect(got.zoomed).toBe(false);
	});

	it("two contacts under 16 px in a row mark the device small, and the mark is kept on the device", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const rig = fresh();
		tap(rig, 1, [5, 5]);
		expect(dev.saves, "one small fingertip is no mark").toEqual([]);
		tap(rig, 2, [8, 6]);
		expect(dev.saves, "the mark goes to this device's own store").toEqual([[LINE_KEY, "16"]]);
		tap(rig, 3, [4, 4]);
		expect(dev.saves, "saved once").toEqual([[LINE_KEY, "16"]]);
		// After a restart the mark holds: four contacts at his sizes in a row no longer move the line.
		useLineStore(deviceStore(dev.backing).store);
		const after = fresh();
		for (let i = 0; i < 4; i++) expect(tap(after, 10 + i, hisSize(i)).refused, `contact ${i + 1} after the restart`).toBe(true);
		expect(tap(after, 20, [24, 24]).refused, "the fifth meets 16 too").toBe(true);
		expect(lineOf(after)).toBe(16);
	});

	it("a device marked small: 12 pen-away contacts in a row at 16-39 px keep the line at 16", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const rig = fresh();
		tap(rig, 1, [5, 5]);
		tap(rig, 2, [7, 7]);
		const sizes: Radii[] = [[16, 16], [22, 21.75], [24, 24], [31.5, 32], [36, 28], [39.75, 39.75]];
		// Six hand rests, two contacts each.
		for (let i = 0; i < 6; i++) {
			const r1 = sizes[i % sizes.length]!;
			const r2 = sizes[(i + 3) % sizes.length]!;
			expect(rest(rig, [10 + 2 * i, 11 + 2 * i], r1, r2).refused, `hand rest ${i + 1}, contacts ${2 * i + 1}-${2 * i + 2}`).toBe(true);
		}
		expect(lineOf(rig)).toBe(16);
		expect(dev.saves, "the mark only").toEqual([[LINE_KEY, "16"]]);
	});

	it("a device never marked: four contacts in a row at 16-39 px move it to 40, one small fingertip before them too", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const rig = fresh();
		tap(rig, 1, [5, 5]);
		expect(rest(rig, [10, 11], [24, 24], [30, 30]).refused, "hand rest 1").toBe(true);
		expect(rest(rig, [12, 13], [22, 26], [36, 28]).refused, "hand rest 2").toBe(true);
		expect(lineOf(rig)).toBe(40);
		expect(dev.saves).toEqual([[LINE_KEY, "40"]]);
		const got = pinchDelta(rig, ...(WIDE_TRIES[1] as [Radii, Radii]), [20, 21]);
		expect(got.bridged, "two of his fingertips pinch").toBe(1);
		expect(got.zoomed).toBe(true);
	});

	it("the way back for a device marked small: 24 contacts in a row at 16-39 px move it to 40", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const rig = fresh();
		tap(rig, 1, [5, 5]);
		tap(rig, 2, [5, 5]);
		for (let i = 0; i < 23; i++) expect(tap(rig, 10 + i, hisSize(i)).refused, `first run, contact ${i + 1}`).toBe(true);
		expect(tap(rig, 40, [8, 6]).refused, "one small fingertip inside the run").toBe(false);
		for (let i = 0; i < 23; i++) expect(tap(rig, 50 + i, hisSize(i)).refused, `second run, contact ${i + 1}`).toBe(true);
		expect(lineOf(rig), "23 in a row: still 16").toBe(16);
		expect(tap(rig, 80, hisSize(23)).refused, "the 24th still meets 16").toBe(true);
		expect(lineOf(rig), "24 in a row: 40").toBe(40);
		expect(dev.saves).toEqual([
			[LINE_KEY, "16"],
			[LINE_KEY, "40"],
		]);
		const got = pinchDelta(rig, ...(WIDE_TRIES[2] as [Radii, Radii]), [90, 91]);
		expect(got.bridged, "then two of his fingertips pinch").toBe(1);
		expect(got.zoomed).toBe(true);
	});

	it("limit: a fresh device whose palms land before any fingertip is on 40 until six fingertips land", () => {
		const dev = deviceStore();
		useLineStore(dev.store);
		const rig = fresh();
		rest(rig, [10, 11], [24, 24], [30, 30]);
		rest(rig, [12, 13], [24, 24], [30, 30]);
		expect(tap(rig, 20, [30, 30]).refused, "limit: a 30 px palm passes on 40").toBe(false);
		for (let i = 0; i < 5; i++) tap(rig, 21 + i, [5, 5]);
		expect(lineOf(rig), "five fingertips in: still 40").toBe(40);
		tap(rig, 26, [6, 6]);
		expect(lineOf(rig)).toBe(16);
		expect(tap(rig, 27, [30, 30]).refused, "six fingertips in: a 30 px palm meets 16 again").toBe(true);
		expect(dev.saves).toEqual([
			[LINE_KEY, "40"],
			[LINE_KEY, "16"],
		]);
	});

	it("the bug report names the line and what moves it", () => {
		useLineStore(deviceStore().store);
		const rig = fresh();
		expect(reportLine(rig)).toBe("  palm line: 16 px, nothing learned yet (4 touches in a row at 16-39 px move it to 40)");
		tap(rig, 1, [5, 5]);
		tap(rig, 2, [5, 5]);
		expect(reportLine(rig)).toBe("  palm line: 16 px, small fingertips seen (24 touches in a row at 16-39 px move it to 40)");
		for (let i = 0; i < 24; i++) tap(rig, 10 + i, hisSize(i));
		expect(reportLine(rig)).toBe("  palm line: 40 px with the pen away (6 touches in a row under 16 px move it to 16)");
		for (let i = 0; i < 5; i++) tap(rig, 40 + i, LIGHT[i % 2]!);
		expect(reportLine(rig), "five light touches: the same row").toBe("  palm line: 40 px with the pen away (6 touches in a row under 16 px move it to 16)");
		tap(rig, 45, LIGHT[0]!);
		expect(reportLine(rig)).toBe("  palm line: 16 px, small fingertips seen (24 touches in a row at 16-39 px move it to 40)");
	});

	it("the line is kept in this device's local store: onloadDevice registers it, and the shield writes nowhere else", () => {
		expect(onloadSource).toMatch(
			/setPalmLineStore\(\{\s*load: \(key\) => this\.app\.loadLocalStorage\(key\)[^}]*save: \(key, value\) => this\.app\.saveLocalStorage\(key, value\),?\s*\}\)/
		);
		expect(shieldSource).not.toMatch(/saveData|saveSettings|\.settings\b|\.vault\b|adapter|localStorage\./);
	});
});

// ---- a pinch already under way ---------------------------------------------

const hoverNow = (rig: Rig): void =>
	(gateOf(rig) as unknown as { penHoverSeen(now: number): void }).penHoverSeen(performance.now());

/** A live pinch on his device: two fingertips land 100 px apart, spread to 200 px, then each later move as given. */
function livePinch(
	rig: Rig,
	later: Array<{ before?: () => void; a: [number, Radii]; b: [number, Radii] }>,
	[r1, r2] = WIDE_TRIES[1] as [Radii, Radii]
) {
	const a0 = touch(2, 350, 300, r1);
	const b0 = touch(3, 450, 300, r2);
	rig.fire("touchstart", [a0], [a0]);
	rig.fire("touchstart", [b0], [a0, b0]);
	const a1 = touch(2, 300, 300, r1);
	const b1 = touch(3, 500, 300, r2);
	rig.fire("touchmove", [a1, b1], [a1, b1]);
	const opened = rig.styles["transform"] ?? "";
	let last: [Touch, Touch] = [a1, b1];
	const steps = later.map(({ before, a, b }) => {
		before?.();
		const at = touch(2, a[0], 300, a[1]);
		const bt = touch(3, b[0], 300, b[1]);
		const got = rig.fire("touchmove", [at, bt], [at, bt]);
		last = [at, bt];
		return {
			transform: rig.styles["transform"] ?? "",
			stoppedAtWindow: got.stoppedAtWindow,
			swallowed: [swallowedNow(rig, 2), swallowedNow(rig, 3)],
		};
	});
	rig.fire("touchend", [last[1]], [last[0]]);
	rig.fire("touchend", [last[0]], []);
	vi.advanceTimersByTime(300);
	return { bridged: rig.bridge.bridged, opened, steps };
}

describe("a PDF pinch under way keeps following the fingers", () => {
	let uninstallWindow: () => void = () => {};
	beforeAll(() => {
		uninstallWindow = installFakeWindow();
	});
	afterAll(() => uninstallWindow());

	const rigs: Rig[] = [];
	const fresh = (): Rig => {
		const rig = buildRig();
		rigs.push(rig);
		return rig;
	};
	beforeEach(() => {
		vi.useFakeTimers();
		useLineStore(learnedStore().store);
	});
	afterEach(() => {
		for (const rig of rigs.splice(0)) {
			(rig.controller as unknown as { router: { dispose(): void } | null }).router?.dispose();
		}
		useLineStore(null);
		vi.useRealTimers();
	});

	it("his device on the wide line: one finger reads 42.75 px on a move while zooming out, the zoom keeps following", () => {
		const rig = fresh();
		const [r1, r2] = WIDE_TRIES[1] as [Radii, Radii];
		const got = livePinch(rig, [
			{ a: [325, [42.75, 32]], b: [475, r2] },
			{ a: [340, r1], b: [460, r2] },
		]);
		const flat = got.steps[0]!;
		const after = got.steps[1]!;
		expect(got.bridged, "precondition: two fingertips started a pinch").toBe(1);
		expect(got.opened, "precondition: the PDF scaled as the fingers spread").toBe("scale(2)");
		expect(flat.stoppedAtWindow, "precondition: the window let the move through").toBe(false);
		const label = `swallowed after the 42.75 px move: finger 1 ${flat.swallowed[0]}, finger 2 ${flat.swallowed[1]}`;
		expect.soft(flat.transform, `${label}: the zoom stopped at the move where one finger read 42.75 px`).toBe("scale(1.5)");
		expect.soft(after.transform, `${label}: the zoom stayed stopped with that finger back at 32 px`).toBe("scale(1.2)");
	});

	it("the pen comes near mid-pinch: the fingers already down keep zooming", () => {
		const rig = fresh();
		const [r1, r2] = WIDE_TRIES[1] as [Radii, Radii];
		const got = livePinch(rig, [{ before: () => hoverNow(rig), a: [325, r1], b: [475, r2] }]);
		const near = got.steps[0]!;
		expect(got.bridged, "precondition: two fingertips started a pinch").toBe(1);
		expect(got.opened, "precondition: the PDF scaled as the fingers spread").toBe("scale(2)");
		expect(near.stoppedAtWindow, "precondition: the window let the fingers already down through").toBe(false);
		const label = `swallowed with the pen near: finger 1 ${near.swallowed[0]}, finger 2 ${near.swallowed[1]}`;
		expect(near.transform, `${label}: the zoom stopped when the pen came near`).toBe("scale(1.5)");
	});

	it("control: a palm landing at 42.75 px on the wide line is swallowed, and its partner starts no pinch", () => {
		const rig = fresh();
		// Landing beside a fingertip in one event, so the window passes it and the shield judges it.
		const palm = touch(4, 500, 578, [42.75, 32]);
		const p = touch(5, 560, 505, [21.25, 21.25]);
		const down = rig.fire("touchstart", [palm, p], [palm, p]);
		expect(down.stoppedAtWindow, "precondition: the window let the landing through").toBe(false);
		expect(down.defaultPrevented, "the palm landing is refused").toBe(true);
		expect(swallowedNow(rig, 4), "the palm is swallowed").toBe(true);
		const p1 = touch(5, 700, 505, [21.25, 21.25]);
		rig.fire("touchmove", [palm, p1], [palm, p1]);
		rig.fire("touchend", [p1], [palm]);
		rig.fire("touchend", [palm], []);
		vi.advanceTimersByTime(300);
		expect(rig.bridge.bridged).toBe(0);
		expect(rig.styles["transform"] ?? "").toBe("");
		expect(rig.wheels.filter((w) => w.ctrlKey)).toEqual([]);
	});

	it("control: the pen near when two fingertips land: no pinch", () => {
		const rig = fresh();
		hoverNow(rig);
		const got = pinchDelta(rig, ...(WIDE_TRIES[1] as [Radii, Radii]));
		expect(got.bridged).toBe(0);
		expect(got.transform).toBe("");
		expect(got.wheels).toBe(0);
		expect(got.zoomed).toBe(false);
	});
});

/** The bug report row that starts with this label, read through the controller's own report. */
function reportRow(rig: Rig, label: string): string {
	const c = rig.controller as unknown as { root: unknown; describe(): string };
	const bare = { querySelectorAll: () => [] };
	c.root = { querySelector: () => bare };
	return c.describe().split("\n").find((l) => l.startsWith(`  ${label}:`)) ?? `(no ${label} row)`;
}
const endsRow = (rig: Rig): string => reportRow(rig, "pinch ends by cause");
const lastEndRow = (rig: Rig): string => reportRow(rig, "last pinch end that was not a lift");

/** Two fingertips land 100 px apart and spread to 200 px; the touches as they now stand. */
function openPinch(rig: Rig, [r1, r2] = WIDE_TRIES[1] as [Radii, Radii]): [Touch, Touch] {
	const a0 = touch(2, 350, 300, r1);
	const b0 = touch(3, 450, 300, r2);
	rig.fire("touchstart", [a0], [a0]);
	rig.fire("touchstart", [b0], [a0, b0]);
	const a1 = touch(2, 300, 300, r1);
	const b1 = touch(3, 500, 300, r2);
	rig.fire("touchmove", [a1, b1], [a1, b1]);
	return [a1, b1];
}

describe("a PDF pinch's hold on its two fingers: where it stops", () => {
	let uninstallWindow: () => void = () => {};
	beforeAll(() => {
		uninstallWindow = installFakeWindow();
	});
	afterAll(() => uninstallWindow());

	const rigs: Rig[] = [];
	const fresh = (): Rig => {
		const rig = buildRig();
		rigs.push(rig);
		return rig;
	};
	beforeEach(() => {
		vi.useFakeTimers();
		useLineStore(learnedStore().store);
	});
	afterEach(() => {
		for (const rig of rigs.splice(0)) {
			(rig.controller as unknown as { router: { dispose(): void } | null }).router?.dispose();
		}
		useLineStore(null);
		vi.useRealTimers();
	});

	it("control: a device on line 16, a pinch finger reads 20 px on a move: swallowed, the zoom stops, no zoom at the lift", () => {
		useLineStore(deviceStore(new Map<string, unknown>([[LINE_KEY, "16"]])).store);
		const rig = fresh();
		expect(lineOf(rig), "precondition: line 16").toBe(16);
		const small: [Radii, Radii] = [
			[8, 8],
			[9, 7],
		];
		const zooms = (): number => rig.wheels.filter((w) => w.ctrlKey).length;
		let zoomsBefore = -1;
		const got = livePinch(rig, [{ before: () => (zoomsBefore = zooms()), a: [325, [20, 20]], b: [475, small[1]] }], small);
		const step = got.steps[0]!;
		expect(got.bridged, "precondition: two small fingertips started a pinch").toBe(1);
		expect(got.opened, "precondition: the PDF scaled as the fingers spread").toBe("scale(2)");
		expect(step.swallowed[0], "the finger at 20 px is swallowed").toBe(true);
		expect(step.transform, "the zoom stopped at that move").toBe("scale(2)");
		expect(zooms(), "no zoom at the lift").toBe(zoomsBefore);
	});

	it("after a third contact ends the pinch, its fingers meet the wide line again", () => {
		const rig = fresh();
		const [a1, b1] = openPinch(rig);
		const c = touch(4, 400, 420, [21.25, 21.25]);
		rig.fire("touchstart", [c], [a1, b1, c]);
		expect(rig.styles["transform"] ?? "", "precondition: the third contact ended the pinch").toBe("");
		const flat = touch(2, 320, 300, [42.75, 32]);
		const b2 = touch(3, 480, 300, [b1.radiusX, b1.radiusY]);
		rig.fire("touchmove", [flat, b2, c], [flat, b2, c]);
		expect(swallowedNow(rig, 2), "the 42.75 px finger is swallowed").toBe(true);
	});

	it("after the pen lands and ends the pinch, its fingers meet the wide line again", () => {
		const rig = fresh();
		const [, b1] = openPinch(rig);
		(rig.bridge as unknown as { cancel(): void }).cancel();
		expect(rig.styles["transform"] ?? "", "precondition: the pen landing ended the pinch").toBe("");
		const flat = touch(2, 320, 300, [42.75, 32]);
		rig.fire("touchmove", [flat, b1], [flat, b1]);
		expect(swallowedNow(rig, 2), "the 42.75 px finger is swallowed").toBe(true);
	});
});

describe("the bug report counts how PDF pinches ended", () => {
	let uninstallWindow: () => void = () => {};
	beforeAll(() => {
		uninstallWindow = installFakeWindow();
	});
	afterAll(() => uninstallWindow());

	const rigs: Rig[] = [];
	const fresh = (): Rig => {
		const rig = buildRig();
		rigs.push(rig);
		return rig;
	};
	beforeEach(() => {
		vi.useFakeTimers();
		useLineStore(learnedStore().store);
	});
	afterEach(() => {
		for (const rig of rigs.splice(0)) {
			(rig.controller as unknown as { router: { dispose(): void } | null }).router?.dispose();
		}
		useLineStore(null);
		vi.useRealTimers();
	});

	it("nothing pinched yet: both rows say none", () => {
		const rig = fresh();
		expect(endsRow(rig)).toBe("  pinch ends by cause: (none this session)");
		expect(lastEndRow(rig)).toBe("  last pinch end that was not a lift: (none this session)");
	});

	it("a pinch that ends at a lift is counted, and no end that was not a lift is kept", () => {
		const rig = fresh();
		const [a1, b1] = openPinch(rig);
		rig.fire("touchend", [b1], [a1]);
		rig.fire("touchend", [a1], []);
		vi.advanceTimersByTime(300);
		expect(endsRow(rig)).toBe("  pinch ends by cause: lift 1");
		expect(lastEndRow(rig)).toBe("  last pinch end that was not a lift: (none this session)");
	});

	it("each cause is counted, and the last end that was not a lift keeps its contacts' radii", () => {
		const rig = fresh();
		// 1: a lift.
		let [a, b] = openPinch(rig);
		rig.fire("touchend", [b], [a]);
		rig.fire("touchend", [a], []);
		vi.advanceTimersByTime(300);
		// 2: a third contact lands.
		[a, b] = openPinch(rig);
		const c = touch(4, 400, 420, [21.25, 21.25]);
		rig.fire("touchstart", [c], [a, b, c]);
		expect(lastEndRow(rig)).toBe(
			"  last pinch end that was not a lift: another contact down; contacts: finger rX=31.5 rY=32.0, finger rX=21.3 rY=31.8, other rX=21.3 rY=21.3"
		);
		rig.fire("touchend", [a, b, c], []);
		// 3: the touch is cancelled.
		[a, b] = openPinch(rig);
		rig.fire("touchcancel", [a, b], []);
		vi.advanceTimersByTime(300);
		expect(lastEndRow(rig)).toBe(
			"  last pinch end that was not a lift: touch cancelled; contacts: finger rX=31.5 rY=32.0, finger rX=21.3 rY=31.8"
		);
		// 4: a finger goes missing with no lift seen.
		[a, b] = openPinch(rig);
		const a2 = touch(2, 290, 300, [31.5, 32]);
		rig.fire("touchmove", [a2], [a2]);
		expect(lastEndRow(rig)).toBe(
			"  last pinch end that was not a lift: a finger gone, no lift seen; contacts: finger rX=31.5 rY=32.0, finger not in the event, last rX=21.3 rY=31.8"
		);
		rig.fire("touchend", [a2], []);
		// 5: the pen lands.
		[a, b] = openPinch(rig);
		(rig.bridge as unknown as { cancel(): void }).cancel();
		expect(lastEndRow(rig)).toBe(
			"  last pinch end that was not a lift: pen landed; contacts: finger rX=31.5 rY=32.0, finger rX=21.3 rY=31.8"
		);
		rig.fire("touchend", [a, b], []);
		expect(endsRow(rig)).toBe(
			"  pinch ends by cause: lift 1, touch cancelled 1, another contact down 1, a finger gone, no lift seen 1, pen landed 1"
		);
	});

	it("line 16: a pinch finger swallowed on a move is named with its radius at the other finger's lift", () => {
		useLineStore(deviceStore(new Map<string, unknown>([[LINE_KEY, "16"]])).store);
		const rig = fresh();
		openPinch(rig, [
			[8, 8],
			[9, 7],
		]);
		const wide = touch(2, 320, 300, [20, 20]);
		const b2 = touch(3, 480, 300, [9, 7]);
		rig.fire("touchmove", [wide, b2], [wide, b2]);
		rig.fire("touchend", [b2], [wide]);
		rig.fire("touchend", [wide], []);
		expect(endsRow(rig)).toBe("  pinch ends by cause: a finger swallowed 1");
		expect(lastEndRow(rig)).toBe(
			"  last pinch end that was not a lift: a finger swallowed; contacts: finger rX=20.0 rY=20.0 swallowed, finger rX=9.0 rY=7.0"
		);
	});
});
