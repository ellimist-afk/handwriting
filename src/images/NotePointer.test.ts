import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import { onPageDrop, pastePlace, pointOf, rightClickOf, rightClickPlace, watchPointer } from "./NotePointer";

type Handler = (e: Record<string, unknown>) => void;
const STOPS = ["preventDefault", "stopPropagation", "stopImmediatePropagation"] as const;

function pane() {
	const heard = new Map<string, { fn: Handler; options?: { capture?: boolean; passive?: boolean } }>();
	const text = { contains: (n: unknown): boolean => n === text || n === word }, round = { contains: (n: unknown): boolean => n === round || text.contains(n) };
	const title = { contains: (n: unknown): boolean => n === title, closest: () => null };
	const page = { contains: (n: unknown): boolean => n === page || n === title || round.contains(n), getBoundingClientRect: () => ({ left: 100, top: 40, right: 900, bottom: 640 }), ownerDocument: { elementFromPoint: (): unknown => word }, clientWidth: 800, clientHeight: 600, clientLeft: 0 };
	const word = {}, bar = {}, rects = vi.fn(() => ({ left: 100, top: 40, width: 800, height: 600 }));
	const palm = vi.fn(() => false);
	const dom = {
		addEventListener: (type: string, fn: Handler, options: object) => { heard.set(type, { fn, options }); },
		removeEventListener: (type: string, fn: Handler) => { if (heard.get(type)?.fn === fn) heard.delete(type); },
	};
	const o = {
		view: { dom, scrollDOM: page, contentDOM: text }, container: { getBoundingClientRect: rects }, camera: {
			at: { x: 0, y: 0 },
			screenToWorld(x: number, y: number) { return { x: x + this.at.x, y: y + this.at.y }; },
			worldToScreen(x: number, y: number) { return { x: x - this.at.x, y: y - this.at.y }; },
		},
		cssScale: 1, scaleGeometryValid: true, pinchPreview: null, destroyed: false, lastPath: "a.md", reloadBindingEpoch: 1, router: { anyGateBlocksNewTouch: palm },
		inkInputPanX: () => 0, inkInputPanY: () => 0, syncCamera() {}, visibleBandArea: () => ({ left: 0, top: 0, width: 800, height: 600 }), winRef: { performance: { now: () => 5000 } },
	};
	const overlay = o as unknown as InkOverlayPlugin, stop = watchPointer(overlay);
	const send = (type: string, e: Record<string, unknown>) => {
		const event: Record<string, unknown> = { target: word, clientX: 300, clientY: 240, width: 20, height: 20, timeStamp: 4990, ...e };
		for (const name of STOPS) event[name] = vi.fn();
		heard.get(type)!.fn(event);
		for (const name of STOPS) expect(event[name], `${type}: ${name}`).not.toHaveBeenCalled();
	};
	const drag = (type: "dragover" | "drop", target: unknown = page, e: Record<string, unknown> = {}) => {
		const dataTransfer = { dropEffect: "none" }, preventDefault = vi.fn();
		heard.get(type)!.fn({ target, clientX: 300, clientY: 240, offsetX: 5, offsetY: 5, defaultPrevented: false, dataTransfer, preventDefault, ...e });
		return [preventDefault.mock.calls.length > 0, dataTransfer.dropEffect];
	};
	return { o, overlay, stop, send, drag, heard, rects, page, text, round, title, word, bar, palm };
}
const mouse = { pointerType: "mouse" }, HERE = { x: 200, y: 200 };

it("every listener but the two for dragged files is passive, and all of them go with the pane", () => {
	const p = pane();
	expect([...p.heard.keys()].sort()).toEqual(["contextmenu", "dragover", "drop", "pointerdown", "pointerenter", "pointerleave", "pointermove", "pointerup"]);
	expect([...p.heard].filter(([, h]) => h.options?.passive !== true).map(([type]) => type).sort()).toEqual(["dragover", "drop"]);
	p.send("pointermove", mouse);
	expect(pastePlace(p.overlay)).toEqual(HERE);
	p.stop();
	expect([p.heard.size, pastePlace(p.overlay)]).toEqual([0, null]);
});

describe("files dragged over the page", () => {
	const takes = vi.fn(() => true), put = vi.fn();
	beforeEach(() => { takes.mockReset().mockReturnValue(true); put.mockReset(); onPageDrop({ takes, put }); });
	afterEach(() => onPageDrop(null));

	it.each(["page", "round"] as const)("beside the text, over the %s: yes, as a copy and with no layout read, and one drop there is handed on once, with its point", on => {
		const p = pane();
		expect(p.drag("dragover", p[on])).toEqual([true, "copy"]);
		expect(p.rects).not.toHaveBeenCalled();
		expect(put).not.toHaveBeenCalled();
		expect(p.drag("drop", p[on])).toEqual([true, "none"]);
		expect(put.mock.calls).toEqual([[p.overlay, { dropEffect: "none" }, { x: 300, y: 240 }]]);
		expect(p.drag("drop", p[on]), "a drop nobody said yes to").toEqual([false, "none"]);
		expect(put).toHaveBeenCalledTimes(1);
	});

	it.each(["text", "word", "title", "bar"] as const)("over the %s: left alone, and so is a drop there after a yes beside it", on => {
		const p = pane();
		p.drag("dragover");
		expect(p.drag("dragover", p[on])).toEqual([false, "none"]);
		expect(p.drag("drop", p[on])).toEqual([false, "none"]);
		expect(put).not.toHaveBeenCalled();
	});

	it("over the scrollbar: left alone", () => {
		const p = pane();
		expect(p.drag("dragover", p.page, { offsetX: 805 })).toEqual([false, "none"]);
	});

	it("what the pictures do not take is left alone, and with nobody to put pictures in nothing is taken", () => {
		const p = pane();
		takes.mockReturnValue(false);
		expect(p.drag("dragover")).toEqual([false, "none"]);
		onPageDrop(null);
		expect(p.drag("dragover")).toEqual([false, "none"]);
	});

	it("what was said yes to is taken from the browser as it is let go, also when the pictures would not take it any more", () => {
		const p = pane();
		p.drag("dragover");
		takes.mockReturnValue(false);
		expect(p.drag("drop")).toEqual([true, "none"]);
		p.drag("dragover");
		expect(p.drag("drop"), "nor a drop after a no").toEqual([false, "none"]);
	});

	it("what somebody else has taken is theirs, over the page and as it is let go", () => {
		const p = pane(), theirs = { defaultPrevented: true };
		expect(p.drag("dragover", p.page, theirs)).toEqual([false, "none"]);
		p.drag("dragover");
		p.drag("drop", p.page, theirs);
		expect(put).not.toHaveBeenCalled();
	});
});

it("a move reads no layout, a mouse that left is forgotten, a pen's hover is no mouse", () => {
	const p = pane();
	p.send("pointermove", mouse);
	p.send("contextmenu", {});
	expect(p.rects).not.toHaveBeenCalled();
	p.send("pointerleave", mouse);
	expect(pastePlace(p.overlay)).toBeNull();
	p.send("pointerenter", mouse);
	expect(pastePlace(p.overlay)).toEqual(HERE);
	p.send("pointerleave", mouse);
	p.send("pointerenter", { pointerType: "pen", clientX: 290 });
	p.send("pointermove", { pointerType: "pen" });
	expect(pastePlace(p.overlay)).toBeNull();
	p.send("pointermove", mouse);
	expect(pastePlace(p.overlay), "a mouse reported where the pen was last seen").toBeNull();
	p.send("pointermove", { ...mouse, clientX: 303 });
	p.send("pointermove", mouse);
	expect(pastePlace(p.overlay), "a mouse that moves from there").toEqual(HERE);
});

it("the place touched last is where the contact lifts; one that lifts outside the pane leaves the place it began at", () => {
	const p = pane();
	p.send("pointerdown", { pointerType: "pen", pointerId: 7 });
	p.send("pointerup", { pointerType: "touch", pointerId: 8, clientX: 700 });
	expect(pastePlace(p.overlay), "another contact's lift").toEqual(HERE);
	p.send("pointerup", { pointerType: "pen", pointerId: 7, clientX: 500 });
	expect(pastePlace(p.overlay)).toEqual({ x: 400, y: 200 });
	p.send("pointerdown", { pointerType: "pen", pointerId: 7 });
	p.send("pointerup", { pointerType: "pen", pointerId: 7, clientX: 950 });
	expect(pastePlace(p.overlay)).toEqual(HERE);
});

it.each(["pen", "touch", "mouse"])("a %s press is kept as a place on the page, while that is in view", pointerType => {
	const p = pane();
	p.send("pointerdown", { pointerType });
	p.send("pointerleave", mouse);
	p.o.camera.at.y = 150;
	expect(pastePlace(p.overlay)).toEqual(HERE);
	p.o.camera.at.y = 250;
	expect(pastePlace(p.overlay)).toBeNull();
});

it("a pan that is not in the scroll yet moves what is in view, and the place under the mouse", () => {
	const p = pane();
	p.send("pointerdown", { pointerType: "pen" });
	Object.assign(p.o, { inkInputPanX: () => 650 });
	expect(pastePlace(p.overlay), "the touched place went out at the right").toBeNull();
	Object.assign(p.o, { inkInputPanX: () => 150 });
	expect(pastePlace(p.overlay)).toEqual(HERE);
	p.send("pointermove", mouse);
	p.send("pointermove", { ...mouse, clientX: 310 });
	expect(pastePlace(p.overlay), "left of the page's own start by now").toEqual({ x: 60, y: 200 });
});

it("a pen or a finger that lands takes the place of a mouse left standing", () => {
	for (const pointerType of ["pen", "touch"]) {
		const p = pane();
		p.send("pointermove", mouse);
		p.send("pointerdown", { pointerType, clientX: 500 });
		expect(pastePlace(p.overlay), pointerType).toEqual({ x: 400, y: 200 });
	}
});

it("a palm, a press on the scrollbar and a press beside the page are none", () => {
	const p = pane();
	p.send("pointerdown", { pointerType: "touch", width: 90, height: 60 });
	p.palm.mockReturnValue(true);
	p.send("pointerdown", { pointerType: "touch" });
	p.send("pointerdown", { pointerType: "mouse", target: p.page, offsetX: 805, offsetY: 100 });
	p.send("pointerdown", { pointerType: "pen", target: p.bar });
	expect(pastePlace(p.overlay)).toBeNull();
	p.send("pointerdown", { pointerType: "pen" });
	expect(pastePlace(p.overlay), "CONTROL: the pen beside its palm").toEqual(HERE);
});

it("a mouse with something over the page under it does not count, the last touch does", () => {
	const p = pane();
	p.send("pointerdown", { pointerType: "pen", clientX: 500 });
	p.send("pointermove", mouse);
	p.page.ownerDocument.elementFromPoint = () => p.bar;
	expect(pastePlace(p.overlay)).toEqual({ x: 400, y: 200 });
});

it.each([
	["a rename or another note in the pane", { lastPath: "b.md" }],
	["the pane's note loaded anew under the same name", { reloadBindingEpoch: 2 }],
])("%s forgets the mouse, the touch and the right-click", (_name, change) => {
	const p = pane();
	p.send("pointerdown", { pointerType: "pen" });
	p.send("pointermove", mouse);
	p.send("contextmenu", {});
	expect([pastePlace(p.overlay), rightClickPlace(p.overlay)]).toEqual([HERE, HERE]);
	Object.assign(p.o, change);
	expect([pastePlace(p.overlay), rightClickPlace(p.overlay), rightClickOf(p.overlay)]).toEqual([null, null, null]);
});

it("a right-click answers for the menu it opens, not for one a second later", () => {
	const p = pane();
	p.send("contextmenu", {});
	expect(rightClickPlace(p.overlay)).toEqual(HERE);
	p.send("contextmenu", { timeStamp: 3900 });
	expect(rightClickPlace(p.overlay)).toBeNull();
});

it("no place while the pane's scale is not settled, and a place goes back to its point on screen", () => {
	const p = pane();
	p.send("pointermove", mouse);
	expect(pointOf(p.overlay, HERE)).toEqual({ x: 300, y: 240 });
	p.o.scaleGeometryValid = false;
	expect([pastePlace(p.overlay), pointOf(p.overlay, HERE)]).toEqual([null, null]);
	p.send("pointerdown", { pointerType: "pen" });
	p.o.scaleGeometryValid = true;
	expect(pastePlace(p.overlay), "a press then keeps no place").toBeNull();
});
