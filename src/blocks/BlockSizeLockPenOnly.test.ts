import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountOverlay, RigEl, RigWin, type MountedOverlay } from "../inline/mountRig.test.util";
import { resetPenOnlyForTest, setPenOnly } from "../inline/PenOnlyTouch";

type Listener = (ev: Event) => void;
interface Heard {
	win: unknown;
	type: string;
	fn: Listener;
	capture: boolean;
}

function matches(el: RigEl, selector: string): boolean {
	return selector.split(",").some((one) => {
		const m = /^([a-z]*)((?:\.[\w-]+)*)$/.exec(one.trim());
		if (!m || (!m[1] && !m[2])) return false;
		return (!m[1] || el.tag === m[1]) && (m[2] ?? "").split(".").filter(Boolean).every((c) => el.classes.has(c));
	});
}

function child(parent: RigEl, tag: string, cls?: string): RigEl {
	const el = parent.createEl(tag, cls === undefined ? {} : { cls });
	(el as unknown as { closest: (s: string) => RigEl | null }).closest = (s: string): RigEl | null => {
		for (let n: RigEl | null = el; n; n = n.parentElement) if (matches(n, s)) return n;
		return null;
	};
	return el;
}

let heard: Heard[];
let mounted: MountedOverlay[];
beforeEach(() => {
	heard = [];
	mounted = [];
	vi.spyOn(RigWin.prototype, "addEventListener").mockImplementation(function (this: RigWin, type: unknown, fn: unknown, opts?: unknown) {
		const capture = opts === true || (typeof opts === "object" && opts !== null && (opts as { capture?: boolean }).capture === true);
		if (typeof type === "string" && typeof fn === "function") heard.push({ win: this, type, fn: fn as Listener, capture });
	} as unknown as RigWin["addEventListener"]);
	vi.spyOn(RigWin.prototype, "removeEventListener").mockImplementation(function (this: RigWin, type: unknown, fn: unknown) {
		heard = heard.filter((h) => !(h.win === this && h.type === type && h.fn === fn));
	} as unknown as RigWin["removeEventListener"]);
	resetPenOnlyForTest();
	setPenOnly(true);
});
afterEach(() => {
	for (const m of mounted.splice(0)) m.destroy();
	resetPenOnlyForTest();
	vi.restoreAllMocks();
});

function note(): { m: MountedOverlay; line: RigEl; button: RigEl; icon: RigEl } {
	const m = mountOverlay("block-lock-pen-only.md");
	mounted.push(m);
	const line = child(m.contentDOM, "div", "cm-line");
	const wrap = child(line, "div", "handwriting-block");
	const button = child(wrap, "button", "handwriting-block-lock");
	const icon = child(button, "svg", "lucide-lock-open");
	return { m, line, button, icon };
}

let nextId = 40;
function fingerDown(m: MountedOverlay, target: RigEl): { pointer: { prevented: boolean; stopped: boolean }; touch: { prevented: boolean; stopped: boolean } } {
	const win = m.doc.defaultView;
	const id = nextId++;
	const send = (type: string, extra: Record<string, unknown>): { prevented: boolean; stopped: boolean } => {
		const seen = { prevented: false, stopped: false };
		const ev = { type, target, preventDefault: () => void (seen.prevented = true), stopPropagation: () => void (seen.stopped = true), stopImmediatePropagation: () => void (seen.stopped = true), ...extra };
		for (const h of heard.filter((x) => x.win === win && x.type === type && x.capture)) h.fn(ev as unknown as Event);
		return seen;
	};
	const pointer = send("pointerdown", { pointerType: "touch", pointerId: id, isPrimary: true, clientX: 400, clientY: 300, width: 10, height: 10, button: 0, buttons: 1 });
	const t = { identifier: id, clientX: 400, clientY: 300, radiusX: 5, radiusY: 5, target };
	const touch = send("touchstart", { changedTouches: [t], touches: [t], targetTouches: [t] });
	return { pointer, touch };
}

describe("Pen only on: a finger on a block's size lock button", () => {
	it("G1: a finger on the button and a finger on its icon are left to the button: neither down is stopped or cancelled", () => {
		const { m, button, icon } = note();
		expect(heard.some((h) => h.win === m.doc.defaultView && h.type === "pointerdown" && h.capture), "the note's gate listens on its window").toBe(true);
		for (const [name, target] of [["the button", button], ["its icon", icon]] as const) {
			const down = fingerDown(m, target);
			expect(down.pointer, `${name}: the pointer down`).toEqual({ prevented: false, stopped: false });
			expect(down.touch, `${name}: the touch start`).toEqual({ prevented: false, stopped: false });
		}
	});

	it("G2: a finger on a line of text beside the button is taken as before (control)", () => {
		const { m, line } = note();
		const down = fingerDown(m, line);
		expect(down.pointer, "the pointer down").toEqual({ prevented: true, stopped: true });
		expect(down.touch, "the touch start").toEqual({ prevented: true, stopped: true });
	});
});
