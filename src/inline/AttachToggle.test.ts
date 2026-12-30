import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import * as obsidian from "obsidian";
import { InlinePenRouter } from "./InlinePenRouter";
import { inlineInk } from "./InkOverlayRegistry";
import { ATTACH_BUTTON_DRAW_PX, attachButtonPoint, HANDLE_TOUCH_PX } from "./LassoTransform";
import { ATTACH_STRINGS } from "./AttachDecoration";
import { doc, tapRig, type RigOpts } from "./attachTapRig.test.util";
import { fakeEl, installFakeWindow, penEvent, recorder } from "../../test/routerHarness";
import type { AttachmentRecord } from "./InkAttachments";
import { invertInkOp, type InkOp } from "./InkHistory";
import { mountOverlay } from "./mountRig.test.util";
import css from "../../styles.css?raw";

let restore: () => void;
beforeAll(() => {
	restore = installFakeWindow();
});
afterAll(() => restore());

const G1 = ["c1", "c2"];
type Menuish = { last: unknown };
const menu = () => (obsidian as unknown as { Menu: Menuish }).Menu;

function toggleRig(path: string, opts: RigOpts = {}) {
	const r = tapRig(path, opts);
	Object.assign((r.overlay as unknown as { view: object }).view, {
		scaleY: 1,
		lineBlockAt: () => ({ top: 80, bottom: 120 }),
		lineBlockAtHeight: (h: number) => {
			const line = doc.line(Math.max(1, Math.min(doc.lines, Math.floor(h / 40) + 1)));
			return { from: line.from, to: line.to, top: (line.number - 1) * 40, bottom: line.number * 40 };
		},
		requestMeasure: (req: { read: () => unknown; write: (m: unknown) => void }) => req.write(req.read()),
	});
	Object.assign(r.overlay, {
		fontZoom: 1,
		followRefAt: () => ({ x: 3, y: 200 }),
		endLiveGestureForHistory: () => {},
		repaintPath: () => {},
		lineAnchorsMoved: () => {},
		currentIndexes: () => [],
		frontierCache: { invalidate: () => {} },
		lastSyncRectLeft: 300,
		lastSyncRectTop: 50,
	});
	const o = r.overlay as unknown as {
		selectionBounds(): { x: number; y: number; width: number; height: number } | null;
		lassoDown(s: object, input: string): void;
		lassoMove(s: object[]): void;
		lassoUp(): void;
		dragTotal: unknown;
		lassoActive: boolean;
	};
	const select = (ids: string[]) => {
		r.selection.selectExactly(ids);
		r.redraw();
	};
	const button = () => attachButtonPoint(o.selectionBounds()!, 1, 1);
	const sample = (x: number, y: number) => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
	const press = (x: number, y: number, input: "pen" | "mouse" | "touch") => {
		o.lassoDown(sample(x, y), input);
		o.lassoMove([sample(x + 2, y + 1)]);
		o.lassoUp();
	};
	const groups = () => inlineInk.attachments(path).map((a) => ({ id: a.id, strokeIds: [...(a as AttachmentRecord).strokeIds].sort() }));
	return { ...r, o, select, button, sample, press, groups };
}

const settle = () => Promise.resolve();

describe("the Attach button is one tap: no menu", () => {
	it("a finger tap on the button with free ink selected attaches it, and the tap is kept from the text", async () => {
		const r = toggleRig("toggle-finger-free.md");
		r.select(["free"]);
		menu().last = null;
		const b = r.button();
		const answer = r.tapAt(b.x, b.y);
		await settle();
		expect(answer, "the overlay took the tap").toBe(true);
		expect(r.groups(), "the free line is a group of its own now").toEqual([
			{ id: "g1", strokeIds: G1 },
			{ id: "g2", strokeIds: ["d1", "d2"] },
			{ id: expect.any(String), strokeIds: ["free"] },
		]);
		expect(menu().last, "no menu").toBeNull();
	});

	it("a finger tap on the button with one whole attached group selected detaches it, and the tap is kept", () => {
		const r = toggleRig("toggle-finger-group.md");
		r.select(G1);
		menu().last = null;
		const b = r.button();
		const answer = r.tapAt(b.x, b.y);
		expect(answer, "the overlay took the tap").toBe(true);
		expect(r.groups().map((g) => g.id), "g1 detached").toEqual(["g2"]);
		expect(menu().last, "no menu").toBeNull();
	});

	it("a pen tap on the button with free ink selected attaches it; no menu opens", async () => {
		const r = toggleRig("toggle-pen-free.md");
		r.select(["free"]);
		menu().last = null;
		const b = r.button();
		r.press(b.x, b.y, "pen");
		await settle();
		expect(menu().last, "no menu").toBeNull();
		expect(r.groups().map((g) => g.strokeIds), "the free line attached").toContainEqual(["free"]);
		expect(r.selected(), "the selection stays").toEqual(["free"]);
	});

	it("a pen tap on the button with one whole attached group selected detaches it; no menu opens", () => {
		const r = toggleRig("toggle-pen-group.md");
		r.select(G1);
		menu().last = null;
		const b = r.button();
		r.press(b.x, b.y, "pen");
		expect(menu().last, "no menu").toBeNull();
		expect(r.groups().map((g) => g.id), "g1 detached").toEqual(["g2"]);
		expect(r.selected(), "the selection stays").toEqual(G1);
	});

	it("a mouse tap on the button with a group and free ink selected attaches the free ink to that group", async () => {
		const r = toggleRig("toggle-mouse-mixed.md");
		r.select([...G1, "free"]);
		menu().last = null;
		const b = r.button();
		r.press(b.x, b.y, "mouse");
		await settle();
		expect(menu().last, "no menu").toBeNull();
		expect(r.groups()[0], "g1 holds the free line too").toEqual({ id: "g1", strokeIds: ["c1", "c2", "free"] });
	});

	it("two taps: attach, then detach; each tap acts once", async () => {
		const r = toggleRig("toggle-twice.md");
		r.select(["free"]);
		const b = r.button();
		r.press(b.x, b.y, "pen");
		await settle();
		expect(r.groups().map((g) => g.strokeIds), "after one tap").toContainEqual(["free"]);
		r.redraw();
		const b2 = r.button();
		r.press(b2.x, b2.y, "pen");
		await settle();
		expect(r.groups().map((g) => g.strokeIds), "after the second tap").not.toContainEqual(["free"]);
	});
});

describe("guards: what does not toggle", () => {
	it("a move past the grab pad lets the press go: nothing attaches or detaches, nothing drags", () => {
		const r = toggleRig("toggle-guard-drag.md");
		r.select(G1);
		const b = r.button();
		r.o.lassoDown(r.sample(b.x, b.y), "pen");
		r.o.lassoMove([r.sample(b.x + 30, b.y)]);
		r.o.lassoMove([r.sample(b.x, b.y)]);
		r.o.lassoUp();
		expect(r.groups().map((g) => g.id)).toEqual(["g1", "g2"]);
		expect([r.o.dragTotal, r.o.lassoActive, r.selected()]).toEqual([null, false, G1]);
	});

	it("a finger tap just outside the button's 44 px square keeps today's answer: the selection goes, the tap goes on", () => {
		const r = toggleRig("toggle-guard-outside.md");
		r.select(["free"]);
		const b = r.button();
		const answer = r.tapAt(b.x, b.y + HANDLE_TOUCH_PX / 2 + 1);
		expect([answer === true, r.selected()]).toEqual([false, []]);
		expect(r.groups().map((g) => g.id)).toEqual(["g1", "g2"]);
	});

	it("a contact the router rejects as a palm, on the button, toggles nothing and keeps the selection", () => {
		const r = toggleRig("toggle-guard-palm.md");
		r.select(G1);
		const h = routerOn(r);
		try {
			(h.router as unknown as { anyGateBlocksNewTouch: () => boolean }).anyGateBlocksNewTouch = () => true;
			const b = r.button();
			h.tap(b.x, b.y);
			expect(h.lifts(), "the palm never reached the tap").toBe(0);
			expect(r.groups().map((g) => g.id), "g1 still attached").toEqual(["g1", "g2"]);
			expect(r.selected()).toEqual(G1);
		} finally {
			h.router.dispose();
		}
	});

	it("iPhone with finger ink: a finger tap on the button is held for the selection, never inked, so the button acts once", () => {
		const r = toggleRig("toggle-guard-iphone.md");
		r.select(G1);
		const h = routerOn(r, { fingerInk: true });
		try {
			const b = r.button();
			h.tap(b.x, b.y);
			expect([h.lifts(), h.downs()], "[tap lifts, pen downs]").toEqual([1, 0]);
			expect(r.groups().map((g) => g.id), "g1 detached once").toEqual(["g2"]);
		} finally {
			h.router.dispose();
		}
	});

	it("iPhone with the lasso tool: the finger's contact on the button through the lasso toggles once", () => {
		const r = toggleRig("toggle-guard-iphone-lasso.md");
		r.select(G1);
		const b = r.button();
		r.press(b.x, b.y, "touch");
		expect(r.groups().map((g) => g.id), "g1 detached once").toEqual(["g2"]);
	});
});

describe("hovering the button shows its words", () => {
	type Made = {
		opts: { cls?: string | string[]; text?: string; attr?: Record<string, string> };
		style: Record<string, string>;
		classes: string[];
		kids: Made[];
		isConnected: boolean;
		createDiv(opts: Made["opts"]): Made;
		addClass(...c: string[]): void;
		removeClass(...c: string[]): void;
		remove(): void;
		getBoundingClientRect(): { width: number; height: number };
	};
	function body(size = { width: 1400, height: 1200 }) {
		const made: Made[] = [], top: Made[] = [];
		const make = (opts: Made["opts"], parent: Made[]): Made => {
			const el: Made = {
				opts,
				style: Object.defineProperty({} as Record<string, string>, "removeProperty", {
					value(this: Record<string, string>, p: string) {
						delete this[p];
					},
				}),
				classes: typeof opts.cls === "string" ? opts.cls.split(" ") : [...(opts.cls ?? [])],
				kids: [],
				isConnected: true,
				createDiv: (o) => make(o, el.kids),
				addClass: (...c) => {
					for (const x of c) if (!el.classes.includes(x)) el.classes.push(x);
				},
				removeClass: (...c) => {
					el.classes = el.classes.filter((x) => !c.includes(x));
				},
				remove: () => {
					el.isConnected = false;
					parent.splice(parent.indexOf(el), 1);
				},
				getBoundingClientRect: () => ({ width: 46, height: 26 }),
			};
			parent.push(el);
			made.push(el);
			return el;
		};
		const b = { clientWidth: size.width, clientHeight: size.height, createDiv: (opts: Made["opts"]) => make(opts, top) };
		const shown = () => top.filter((e) => e.classes.includes("tooltip"));
		return { b, made, shown };
	}
	const rule = (sel: string): Record<string, string> => {
		const blocks = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.trim() === sel);
		expect(blocks.length, `one styles.css rule for ${sel}`).toBe(1);
		const decls = blocks[0]![2]!.split(";").map((d) => d.trim()).filter(Boolean);
		return Object.fromEntries(decls.map((d) => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()]));
	};
	const hoverOf = (r: ReturnType<typeof toggleRig>) => (r.overlay as unknown as { attachHover?: (s: object, pointerType: string) => void }).attachHover;
	const px = (v: string | undefined) => Number(String(v).replace("px", ""));

	it("a pen hovering on the button shows Attach in the plugin's own label under the button; moving off takes the label off", () => {
		const r = toggleRig("toggle-hover.md");
		const { b, shown } = body();
		Object.assign(r.overlay, { container: { ownerDocument: { body: b } } });
		r.select(["free"]);
		const p = r.button();
		const hover = hoverOf(r);
		expect(typeof hover, "attachHover is wired").toBe("function");
		hover!.call(r.overlay, r.sample(p.x, p.y), "pen");
		expect((ATTACH_STRINGS as Record<string, string>)["button"]).toBe("Attach");
		expect(shown(), "one label on the page").toHaveLength(1);
		const tip = shown()[0]!;
		expect(tip.opts.text, "it reads Attach").toBe("Attach");
		expect(tip.classes, "Obsidian's tooltip class, and the plugin's name for its label").toEqual(["tooltip", "hw-attach-tip"]);
		expect(tip.opts.attr, "no aria-label for Obsidian to hang its own tooltip from").toBeUndefined();
		expect(tip.kids.map((k) => k.classes), "Obsidian's tooltip arrow").toEqual([["tooltip-arrow"]]);
		expect(tip.style.pointerEvents, "no pointer events written on it: its rule in styles.css takes them").toBeUndefined();
		expect(rule(".tooltip.hw-attach-tip"), "its rule: no pointer events, and at 0, 0 when the overlay's writes are off").toEqual({ "pointer-events": "none", top: "0", left: "0" });
		expect(px(tip.style.left), "on the button's middle, client px").toBeCloseTo(300 + p.x, 6);
		expect(px(tip.style.top), "8 px under the button, client px").toBeCloseTo(50 + p.y + ATTACH_BUTTON_DRAW_PX / 2 + 8, 6);
		expect([tip.style.width, tip.style.height], "held at its measured size").toEqual(["46px", "26px"]);
		const placed = { ...tip.style };
		hover!.call(r.overlay, r.sample(p.x + 1, p.y), "pen");
		expect(shown(), "a move on the button keeps the one label").toEqual([tip]);
		expect(tip.style, "and writes nothing").toEqual(placed);
		r.redraw();
		expect(shown(), "a repaint with the button keeps it").toEqual([tip]);
		hover!.call(r.overlay, r.sample(p.x, p.y + 40), "pen");
		expect(shown(), "moving off takes the label off the page").toEqual([]);
		expect(tip.isConnected).toBe(false);
		hover!.call(r.overlay, r.sample(p.x, p.y + 41), "pen");
		expect(shown(), "still none").toEqual([]);
		hover!.call(r.overlay, r.sample(p.x, p.y), "pen");
		expect(shown(), "back on the button: one label again").toHaveLength(1);
	});

	it("the words say what the press will do: Detach over one whole attached group, Attach over anything else, and the press does what they said", async () => {
		const r = toggleRig("toggle-hover-word.md");
		const { b, shown } = body();
		const own = (r.overlay as unknown as { container?: unknown }).container;
		const words = (ids: string[]) => {
			r.select(ids);
			const p = r.button();
			Object.assign(r.overlay, { container: { ownerDocument: { body: b } } });
			hoverOf(r)!.call(r.overlay, r.sample(p.x, p.y), "pen");
			Object.assign(r.overlay, { container: own });
			return shown().map((t) => t.opts.text);
		};
		expect(words(G1), "one whole attached group").toEqual(["Detach"]);
		expect(words(["free"]), "free ink").toEqual(["Attach"]);
		expect(words([...G1, "free"]), "a group and free ink").toEqual(["Attach"]);
		expect(words([...G1, "d1", "d2"]), "two whole groups").toEqual(["Attach"]);
		expect(words(["c1"]), "part of a group").toEqual(["Detach"]);
		expect(words(["free"]), "free ink before the press").toEqual(["Attach"]);
		const p = r.button();
		r.press(p.x, p.y, "pen");
		await settle();
		expect(r.groups().map((g) => g.strokeIds), "the press attached").toContainEqual(["free"]);
		r.redraw();
		expect(words(["free"]), "the same ink, now one whole group").toEqual(["Detach"]);
		const q = r.button();
		r.press(q.x, q.y, "pen");
		await settle();
		expect(r.groups().map((g) => g.strokeIds), "the press detached").not.toContainEqual(["free"]);
		r.redraw();
		expect(words(["free"]), "free again").toEqual(["Attach"]);
	});

	async function attachedByTap(path: string) {
		const r = toggleRig(path);
		const { b, shown } = body();
		const own = (r.overlay as unknown as { container?: unknown }).container;
		r.select(["free"]);
		const p = r.button();
		r.press(p.x, p.y, "pen");
		await settle();
		expect(r.groups().map((g) => g.strokeIds), "precondition: the tap attached").toContainEqual(["free"]);
		const steps = r.sent.flatMap((spec) => [spec.effects ?? []].flat().map((e) => (e as { value: InkOp }).value)).filter((op) => op?.type === "attach");
		expect(steps, "precondition: the Attach is one history step").toHaveLength(1);
		r.redraw();
		const hover = () => {
			const q = r.button();
			Object.assign(r.overlay, { container: { ownerDocument: { body: b } } });
			hoverOf(r)!.call(r.overlay, r.sample(q.x, q.y), "pen");
			Object.assign(r.overlay, { container: own });
		};
		const step = (op: InkOp) => {
			const asked = r.repaints();
			expect((r.overlay as unknown as { applyInkOp(op: InkOp): boolean }).applyInkOp(op), "the step applied").toBe(true);
			expect(r.repaints(), "the step asked for a repaint").toBeGreaterThan(asked);
			return r.redraw().filter((c) => c.startsWith("button"));
		};
		const said = () => shown().map((t) => ({ text: t.opts.text, style: { ...t.style } }));
		return { r, hover, step, said, undo: invertInkOp(steps[0]!) };
	}

	it("the pen not moved: Undo of the Attach turns the words Detach into Attach, as the button is drawn and the tap", async () => {
		const { r, hover, step, said, undo } = await attachedByTap("toggle-hover-undo.md");
		hover();
		const before = said();
		expect(before.map((t) => t.text), "precondition: the hover says Detach").toEqual(["Detach"]);
		expect(step(undo), "Undo: the button is drawn loose").toEqual(["button loose"]);
		expect(r.selected(), "the selection stays").toEqual(["free"]);
		expect(said(), "after Undo, the pen not moved: Attach, in the same place").toEqual([{ text: "Attach", style: before[0]!.style }]);
		const p = r.button();
		r.press(p.x, p.y, "pen");
		await settle();
		expect(r.groups().map((g) => g.strokeIds), "the tap did what the words said: it attached").toContainEqual(["free"]);
	});

	it("the pen not moved: Redo of the Attach turns the words Attach into Detach, as the button is drawn and the tap", async () => {
		const { r, hover, step, said, undo } = await attachedByTap("toggle-hover-redo.md");
		expect(step(undo), "precondition: Undo, the button is drawn loose").toEqual(["button loose"]);
		expect(said(), "Undo with no label up makes none").toEqual([]);
		hover();
		const before = said();
		expect(before.map((t) => t.text), "precondition: the hover says Attach").toEqual(["Attach"]);
		expect(step(invertInkOp(undo)), "Redo: the button is drawn attached").toEqual(["button attached"]);
		expect(r.selected(), "the selection stays").toEqual(["free"]);
		expect(said(), "after Redo, the pen not moved: Detach, in the same place").toEqual([{ text: "Detach", style: before[0]!.style }]);
		const p = r.button();
		r.press(p.x, p.y, "pen");
		await settle();
		expect(r.groups().map((g) => g.strokeIds), "the tap did what the words said: it detached").not.toContainEqual(["free"]);
	});

	it("near the window's bottom right edge the label stays inside, its arrow still over the button", () => {
		const r = toggleRig("toggle-hover-edge.md");
		r.select(["free"]);
		const p = r.button(), cx = 300 + p.x, foot = 50 + p.y + ATTACH_BUTTON_DRAW_PX / 2;
		const { b, shown } = body({ width: cx + 20, height: foot + 10 });
		Object.assign(r.overlay, { container: { ownerDocument: { body: b } } });
		hoverOf(r)!.call(r.overlay, r.sample(p.x, p.y), "pen");
		const tip = shown()[0];
		expect(tip, "one label").toBeDefined();
		expect(px(tip!.style.top), "8 px up from the bottom edge").toBeCloseTo(foot + 10 - 26 - 8, 6);
		expect(px(tip!.style.left), "moved in from the right").toBeCloseTo(cx - 11, 6);
		const arrow = tip!.kids[0]!;
		expect([arrow.style.left, arrow.style.right], "the arrow moved right by as much, to stay on the button").toEqual([undefined, `${23 - 11 - 4}px`]);
		expect(arrow.classes, "placed from the right").toEqual(["tooltip-arrow", "hw-attach-tip-arrow-from-right"]);
		expect(rule(".tooltip.hw-attach-tip > .tooltip-arrow.hw-attach-tip-arrow-from-right"), "whose rule drops Obsidian's left").toEqual({ left: "initial" });
		expect(rule(".tooltip.hw-attach-tip > .tooltip-arrow.hw-attach-tip-arrow-from-left"), "and the left side's twin drops its right").toEqual({ right: "initial" });
	});

	it("two overlays on one page never show two labels", () => {
		const a = toggleRig("toggle-hover-two-a.md"), c = toggleRig("toggle-hover-two-b.md");
		const { b, shown } = body();
		for (const r of [a, c]) {
			Object.assign(r.overlay, { container: { ownerDocument: { body: b } } });
			r.select(["free"]);
		}
		const onButton = (r: typeof a) => {
			const p = r.button();
			hoverOf(r)!.call(r.overlay, r.sample(p.x, p.y), "pen");
		};
		const off = (r: typeof a) => (r.overlay as unknown as { attachHoverOff(): void }).attachHoverOff();
		onButton(a);
		const first = shown();
		expect(first, "A shows the label").toHaveLength(1);
		onButton(c);
		expect(shown(), "B takes the same label over: still one").toEqual(first);
		off(a);
		expect(shown(), "A's hide leaves B's label").toEqual(first);
		off(c);
		expect(shown(), "B's hide takes it off").toEqual([]);
	});

	function mountedHover(path: string) {
		const m = mountOverlay(path);
		Object.assign(m.o, { attachButtonAt: () => true, selectionBounds: () => ({ x: 40, y: 40, width: 100, height: 60 }) });
		(m.o.attachHover as (s: object, pt: string) => void).call(m.o, { x: 90, y: 110, pressure: 0, timestamp: 0, tiltX: 0, tiltY: 0 }, "pen");
		return { m, label: () => m.doc.body.find("tooltip") };
	}

	it("the pen leaving hover range over the button takes Attach off at once", () => {
		const { m, label } = mountedHover("toggle-hover-leave.md");
		onTestFinished(() => m.destroy());
		expect(label(), "the hover showed the label").not.toBeNull();
		const router = m.o.router as { cb: { onPenLeave(): void } };
		router.cb.onPenLeave();
		expect(label(), "the leave took it off the page").toBeNull();
		router.cb.onPenLeave();
		expect(label(), "a second leave finds none").toBeNull();
	});

	it("the label goes with the selection, the pen not moved", () => {
		const { m, label } = mountedHover("toggle-hover-unselect.md");
		onTestFinished(() => m.destroy());
		expect(label(), "the hover showed the label").not.toBeNull();
		Object.assign(m.o, { selectionBounds: () => null });
		(m.o.redrawSelectionUI as () => void).call(m.o);
		expect(label(), "the repaint with no button took it off").toBeNull();
	});

	it("the label goes when its overlay closes", () => {
		const { m, label } = mountedHover("toggle-hover-close.md");
		expect(label(), "the hover showed the label").not.toBeNull();
		m.destroy();
		expect(label(), "no label left in the body").toBeNull();
	});

	it("CONTROL: a finger over the button gets no hover words", () => {
		const r = toggleRig("toggle-hover-touch.md");
		const { b, made } = body();
		Object.assign(r.overlay, { container: { ownerDocument: { body: b } } });
		r.select(["free"]);
		const p = r.button();
		hoverOf(r)!.call(r.overlay, r.sample(p.x, p.y), "touch");
		expect(made).toEqual([]);
	});

	it("CONTROL: with nothing selected there is no button and no label", () => {
		const r = toggleRig("toggle-hover-none.md");
		const { b, made } = body();
		Object.assign(r.overlay, { container: { ownerDocument: { body: b } } });
		const hover = hoverOf(r);
		expect(typeof hover, "attachHover is wired").toBe("function");
		hover!.call(r.overlay, r.sample(100, 100), "pen");
		expect(made).toEqual([]);
	});
});

function routerOn(r: ReturnType<typeof tapRig>, opts: { fingerInk?: boolean } = {}) {
	const win = {
		devicePixelRatio: 1,
		addEventListener: () => {},
		removeEventListener: () => {},
		setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms) as unknown as number,
		clearTimeout: (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
		requestAnimationFrame: () => 1,
		cancelAnimationFrame: () => {},
	};
	const el = Object.assign(fakeEl(), { scrollWidth: 800, clientWidth: 800, scrollHeight: 3600, clientHeight: 600, ownerDocument: { defaultView: win } });
	const rec = recorder();
	let lifts = 0, downs = 0;
	const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement, {
		...rec.cb,
		onPenDown: () => void downs++,
		fingerInk: () => opts.fingerInk ?? false,
		penOff: () => false,
		claimTouch: (s: { x: number; y: number }) =>
			(r.overlay as unknown as { selectionContactAt(w: { x: number; y: number }, input: string): string | null }).selectionContactAt(r.camera.screenToWorld(s.x, s.y), "touch") !== null,
		onTapLift: (s: { x: number; y: number }, ev: object) => {
			lifts++;
			return (r.overlay as unknown as { tapReleasesSelection(s: object, ev?: object): unknown }).tapReleasesSelection(s, ev);
		},
	} as never, () => 1);
	const touch = (type: string, x: number, y: number, t: number) => {
		const ev = penEvent(type, t, { pointerId: 31, pointerType: "touch", x, y, pressure: 0, buttons: type === "pointerup" ? 0 : 1 }) as unknown as Record<string, unknown>;
		ev.preventDefault = () => {};
		ev.stopPropagation = () => {};
		const h = el.handlers.get(type);
		if (!h) throw new Error(`missing handler ${type}`);
		h(ev as unknown as Event);
	};
	const tap = (x: number, y: number) => {
		touch("pointerdown", x, y, 10);
		touch("pointerup", x, y, 90);
	};
	return { router, tap, lifts: () => lifts, downs: () => downs };
}
