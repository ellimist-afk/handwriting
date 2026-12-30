import type { EditorView } from "@codemirror/view";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage, type PageData } from "../model/PageData";
import { BlockInkWidget, type BlockEmbedHost } from "./BlockEmbedExtension";
import * as Hits from "./BlockHits";
import { BlockPenContact } from "./BlockPenContact";
import { beginBlockContact, changeBlockStrokes, endBlockContact, liveBlockPage, bindBlockPermission, setBlockSaves } from "./BlockInkSession";

const BLOCK_1 = "22222222-3333-4444-5555-666666666666.block1";

interface FakeEl {
	tag: string;
	className: string;
	style: Record<string, string>;
	children: FakeEl[];
	clientWidth: number;
	width: number;
	height: number;
	isConnected: boolean;
	attrs: Record<string, string>;
	classes: Set<string>;
	listeners: Record<string, Array<(e: unknown) => void>>;
	classList: { toggle(name: string, on?: boolean): boolean; contains(name: string): boolean };
	createEl(tag: string, o?: { cls?: string; attr?: Record<string, string> }): FakeEl;
	setCssStyles(styles: Record<string, string>): void;
	setAttribute(name: string, value: string): void;
	addEventListener(type: string, fn: (e: unknown) => void): void;
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
	getContext(): null;
}

const ORIGIN = { left: 50, top: 300 };
const PANE = 850;
let scrolledLeft = 0;

function el(tag = "div", className = ""): FakeEl {
	const e: FakeEl = {
		tag,
		className,
		style: {},
		children: [],
		clientWidth: 0,
		width: 0,
		height: 0,
		isConnected: true,
		attrs: {},
		classes: new Set(className.split(" ").filter(Boolean)),
		listeners: {},
		classList: {
			toggle(name, on) {
				const want = on ?? !e.classes.has(name);
				if (want) e.classes.add(name);
				else e.classes.delete(name);
				return want;
			},
			contains: (name) => e.classes.has(name),
		},
		createEl(childTag, o) {
			const c = el(childTag, o?.cls ?? "");
			for (const [k, v] of Object.entries(o?.attr ?? {})) c.attrs[k] = v;
			e.children.push(c);
			return c;
		},
		setCssStyles(styles) {
			Object.assign(e.style, styles);
		},
		setAttribute(name, value) {
			e.attrs[name] = value;
		},
		addEventListener(type, fn) {
			(e.listeners[type] ??= []).push(fn);
		},
		getBoundingClientRect() {
			const left = ORIGIN.left - scrolledLeft + (e.tag === "button" ? parseFloat(e.style.left || "0") : 0);
			const top = ORIGIN.top + (e.tag === "button" ? 4 : 0);
			const width = e.tag === "button" ? 32 : e.clientWidth;
			const height = e.tag === "button" ? 32 : parseFloat(e.style.height || "0");
			return { left, top, right: left + width, bottom: top + height, width, height };
		},
		getContext: () => null,
	};
	return e;
}

interface Measure {
	read: () => unknown;
	write: (m: unknown) => void;
}

let measures: Measure[];
let scrollers: Array<{ listeners: Array<() => void> }>;
let shown: Array<{ widget: BlockInkWidget; wrap: FakeEl }>;

beforeEach(() => {
	measures = [];
	scrollers = [];
	shown = [];
	scrolledLeft = 0;
	vi.stubGlobal("createDiv", (o?: { cls?: string }) => el("div", o?.cls));
	vi.stubGlobal("window", { devicePixelRatio: 1 });
	vi.stubGlobal("ResizeObserver", class { observe(): void {} unobserve(): void {} disconnect(): void {} });
	setBlockSaves({ schedule: () => undefined });
	bindBlockPermission(() => true);
});

afterEach(() => {
	for (const { widget, wrap } of shown) {
		widget.destroy(wrap as unknown as HTMLElement);
		wrap.isConnected = false;
	}
	setBlockSaves(null);
	vi.unstubAllGlobals();
});

function editor(pane = false): EditorView {
	if (!pane) return { requestMeasure: (m: Measure) => void measures.push(m) } as unknown as EditorView;
	const listeners: Array<() => void> = [];
	scrollers.push({ listeners });
	const scrollDOM = {
		clientLeft: 0,
		clientWidth: PANE,
		get scrollLeft() { return scrolledLeft; },
		getBoundingClientRect: () => ({ left: 0, top: 0, right: PANE, bottom: 900, width: PANE, height: 900 }),
		addEventListener: (type: string, fn: () => void) => void (type === "scroll" && listeners.push(fn)),
		removeEventListener: () => undefined,
	};
	return { requestMeasure: (m: Measure) => void measures.push(m), scrollDOM } as unknown as EditorView;
}

const view = editor();
const host = { rowPx: () => 20, guideColor: () => "#999" } as unknown as BlockEmbedHost;

function flush(): void {
	for (const m of measures.splice(0)) m.write(m.read());
}

type Stroke = PageData["strokes"][number];
const line = (id: string, x0: number, y0: number, x1: number, y1: number): Stroke =>
	({ id, color: "#000", width: 2, tool: "pen", createdAt: 1, points: [{ x: x0, y: y0, pressure: 0.5, t: 0 }, { x: x1, y: y1, pressure: 0.5, t: 8 }], bbox: { x: Math.min(x0, x1) - 2, y: Math.min(y0, y1) - 2, width: Math.abs(x1 - x0) + 4, height: Math.abs(y1 - y0) + 4 } }) as Stroke;

function pageOf(box: NonNullable<PageData["blockBox"]>, strokes: Stroke[]): PageData {
	const page = emptyPage(BLOCK_1);
	page.surface = "block";
	page.blockBox = box;
	page.strokes = strokes;
	return page;
}

function drawn(
	box: NonNullable<PageData["blockBox"]> = { width: 600, height: 120 },
	o: { strokes?: Stroke[]; in?: EditorView; host?: BlockEmbedHost } = {}
): { wrap: FakeEl; button: FakeEl | undefined; page: PageData } {
	const page = pageOf(box, o.strokes ?? [line("s", 10, 10, 300, 100)]);
	const widget = new BlockInkWidget(BLOCK_1, "stamp-1", page, o.host ?? host);
	const wrap = widget.toDOM(o.in ?? view) as unknown as FakeEl;
	wrap.clientWidth = 800;
	shown.push({ widget, wrap });
	flush();
	return { wrap, button: wrap.children.find((c) => c.tag === "button"), page };
}

const click = (b: FakeEl): void => {
	for (const fn of b.listeners.click ?? []) fn({ preventDefault() {}, stopPropagation() {} });
};
const blockLockAt = (): ((v: EditorView, x: number, y: number) => Hits.BlockHit | null) | undefined =>
	(Hits as unknown as { blockLockAt?: (v: EditorView, x: number, y: number) => Hits.BlockHit | null }).blockLockAt;

describe("a drawn block's size lock button", () => {
	it("W1: is one button inside the frame at its top right corner, open while the block fits its ink", () => {
		const { wrap, button } = drawn();
		expect(wrap.children.filter((c) => c.tag === "button"), "the block drew no button").toHaveLength(1);
		expect(button!.classes.has("handwriting-block-lock"), "the button's class").toBe(true);
		expect(button!.style.left, "its right edge 4 px in from the frame's right edge (800 px)").toBe("764px");
		expect(button!.classes.has("is-locked"), "a block never locked shows the lock closed").toBe(false);
		expect(button!.attrs["aria-pressed"]).toBe("false");
		expect(button!.attrs["aria-label"], "the button carries words").toBeUndefined();
	});

	it("W2: a click (a mouse, a finger tap) is one toggle: on, then off", () => {
		const { button } = drawn();
		expect(button, "the block drew no button").toBeDefined();
		click(button!);
		expect(liveBlockPage(BLOCK_1)?.blockBox?.locked, "the click did not lock the block").toBe(true);
		expect(button!.classes.has("is-locked"), "the button does not show the lock closed").toBe(true);
		expect(button!.attrs["aria-pressed"]).toBe("true");
		click(button!);
		expect(liveBlockPage(BLOCK_1)?.blockBox?.locked, "the second click did not unlock the block").toBeUndefined();
		expect(button!.classes.has("is-locked"), "the button does not show the lock open").toBe(false);
	});

	it("W3: a block drawn locked shows the lock closed", () => {
		const { button } = drawn({ width: 600, height: 120, locked: true });
		expect(button, "the block drew no button").toBeDefined();
		expect(button!.classes.has("is-locked")).toBe(true);
		expect(button!.attrs["aria-pressed"]).toBe("true");
	});

	it("W4: the pen route finds the 40 px touch area only, a pen press is one toggle, and the click it brings is swallowed", () => {
		const { button } = drawn();
		expect(button, "the block drew no button").toBeDefined();
		const r = button!.getBoundingClientRect();
		const find = blockLockAt();
		expect(find, "the pen route has no button to ask for").toBeTypeOf("function");
		expect(find!(view, r.left - 3.9, r.top - 3.9)?.pageId, "the touch area's corner, 4 px out").toBe(BLOCK_1);
		expect(find!(view, r.left - 4.1, r.top + 10), "past 4 px out is not the button").toBeNull();
		expect(find!(view, r.right + 4.1, r.top + 10), "past 4 px out is not the button").toBeNull();
		expect(find!(view, r.left + 10, r.bottom + 4.1), "past 4 px out is not the button").toBeNull();
		find!(view, r.left + 16, r.top + 16)!.lock!.press();
		expect(liveBlockPage(BLOCK_1)?.blockBox?.locked, "the pen press did not lock the block").toBe(true);
		click(button!);
		expect(liveBlockPage(BLOCK_1)?.blockBox?.locked, "the click after the pen press pressed it again").toBe(true);
	});

	it("W5: the frame, its layers and its height are as before beside the button (control)", () => {
		const { wrap } = drawn();
		const canvases = wrap.children.filter((c) => c.tag === "canvas");
		expect(canvases.map((c) => c.style.width), "the three layers at the text width").toEqual(["800px", "800px", "800px"]);
		expect(wrap.style.height, "six rows of 20 px").toBe("120px");
		expect(wrap.style.width, "the block DOM's width").toBe("100%");
	});

	it("W6: a second pane showing the block shows the lock the first pane set, at the same frame", () => {
		const one = drawn();
		const two = drawn(undefined, { in: editor() });
		expect(one.button, "the block drew no button").toBeDefined();
		click(one.button!);
		expect(two.button!.classes.has("is-locked"), "the second pane does not show the lock").toBe(true);
		expect(two.wrap.style.height, "the second pane's frame").toBe(one.wrap.style.height);
		click(two.button!);
		expect(one.button!.classes.has("is-locked"), "the first pane does not show the unlock").toBe(false);
	});

	it("W7: ink written under a locked block keeps its height, so the text below does not move; unlocked, it grows", () => {
		const { wrap, page } = drawn({ width: 600, height: 120, locked: true }, { strokes: [] });
		expect(wrap.style.height).toBe("120px");
		changeBlockStrokes(BLOCK_1, (list) => [...list, line("low", 20, 300, 80, 320)], page, 20, 600);
		flush();
		expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "premise: the stroke is saved").toEqual(["low"]);
		expect(liveBlockPage(BLOCK_1)?.blockBox, "the locked box changed").toEqual({ width: 600, height: 120, locked: true });
		expect(wrap.style.height, "the locked block grew").toBe("120px");
		setBlockSaves(null);
		setBlockSaves({ schedule: () => undefined });
		bindBlockPermission(() => true);
		const open = drawn({ width: 600, height: 120 }, { strokes: [] });
		changeBlockStrokes(BLOCK_1, (list) => [...list, line("low", 20, 300, 80, 320)], open.page, 20, 600);
		flush();
		expect(parseFloat(open.wrap.style.height ?? ""), "premise: an unlocked block grows for the same ink").toBeGreaterThan(120);
	});

	it("W8: a block wider than the pane, Infinite canvas on, keeps the button at the pane's right edge as the note scrolls", () => {
		const wide = { rowPx: () => 20, guideColor: () => "#999", infiniteCanvas: () => true } as unknown as BlockEmbedHost;
		const pane = editor(true);
		const { button } = drawn({ width: 2000, height: 120, madeWidth: 800 }, { in: pane, host: wide });
		expect(button, "the block drew no button").toBeDefined();
		const frame = Hits.blockAt(pane, ORIGIN.left + 10, ORIGIN.top + 10)!.layout()!;
		expect(frame.cssWidth, "premise: the frame runs past the pane").toBeGreaterThan(800);
		const onScreen = (): void => {
			const r = button!.getBoundingClientRect();
			expect(r.right, "the button is past the pane's right edge").toBeLessThanOrEqual(PANE);
			expect(r.left, "the button is left of the pane").toBeGreaterThanOrEqual(0);
		};
		expect(button!.style.left, "at the pane's right edge, not the frame's").toBe(`${800 - 36}px`);
		onScreen();
		scrolledLeft = 600;
		for (const s of scrollers) for (const fn of s.listeners) fn();
		expect(button!.style.left, "scrolled 600 px, the button did not follow").toBe(`${Math.min(frame.cssWidth, 800 + 600) - 36}px`);
		onScreen();
	});

	it("W9: styles.css draws the button as the glyph alone while it is open, in one block of rules of its own class, and the bin as the glyph alone", () => {
		const css = readFileSync("styles.css", "utf8");
		const rules = css.split("}").map((r) => r.trim()).filter((r) => r.includes("{"));
		const mine = rules.map((r, i) => ({ r, i })).filter(({ r }) => r.slice(0, r.indexOf("{")).includes("handwriting-block-lock"));
		expect(mine.length, "no rule for the button").toBeGreaterThan(0);
		expect(mine.map(({ i }) => i - mine[0]!.i), "the button's rules are not one block").toEqual(mine.map((_, k) => k));
		const plate = mine.filter(({ r }) => /[.]is-locked::before\s*$/.test(r.slice(0, r.indexOf("{"))));
		expect(plate.length, "the closed lock's plate is one rule").toBe(1);
		const bin = rules.filter((r) => r.slice(0, r.indexOf("{")).includes("handwriting-block-bin"));
		expect(bin.length, "no rule for the bin").toBeGreaterThan(0);
		for (const r of [...mine.map((m) => m.r), ...bin]) {
			if (r === plate[0]!.r) continue;
			const decls = r.slice(r.indexOf("{") + 1);
			for (const m of decls.matchAll(/(^|;|\n)\s*(background(?:-color)?|border|box-shadow)\s*:\s*([^;]+)/g)) {
				expect(m[3]!.trim(), `${m[2]} in "${r.slice(0, r.indexOf("{")).trim()}" paints a plate`).toBe("none");
			}
		}
		for (const base of [mine[0]!.r, bin[0]!]) {
			for (const d of ["background: none", "border: none", "box-shadow: none"]) expect(base, `the button's rule lacks ${d}`).toContain(d);
		}
	});
});

describe("presses that wait for a pen contact to end", () => {
	it("W10: two clicks while a pen contact is down, one in each of two panes, are two toggles at the lift: on, then off", () => {
		const boxes: Array<PageData["blockBox"]> = [];
		setBlockSaves({ schedule: (_id, data) => void boxes.push(data.blockBox) });
		bindBlockPermission(() => true);
		const one = drawn();
		const two = drawn(undefined, { in: editor() });
		beginBlockContact(BLOCK_1);
		click(one.button!);
		click(two.button!);
		expect(boxes, "a press saved while the pen was down").toEqual([]);
		endBlockContact(BLOCK_1);
		expect(boxes.map((b) => b?.locked), "the two presses at the lift").toEqual([true, undefined]);
		expect(liveBlockPage(BLOCK_1)?.blockBox?.locked, "the block after two presses").toBeUndefined();
		expect(one.button!.classes.has("is-locked"), "the first pane shows the block locked").toBe(false);
		expect(two.button!.classes.has("is-locked"), "the second pane shows the block locked").toBe(false);
	});

	it("W11: an unlock pressed while a pen contact is down fits to the cap at the lift, Infinite canvas switched either way", () => {
		let infinite = false;
		const switching = { rowPx: () => 20, guideColor: () => "#999", infiniteCanvas: () => infinite } as unknown as BlockEmbedHost;
		const unlocked = (atPress: boolean, atLift: boolean): number | undefined => {
			setBlockSaves(null);
			const boxes: Array<PageData["blockBox"]> = [];
			setBlockSaves({ schedule: (_id, data) => void boxes.push(data.blockBox) });
			bindBlockPermission(() => true);
			infinite = atPress;
			const { button } = drawn({ width: 600, height: 120, locked: true }, { strokes: [line("far", 20, 40, 1500, 60)], in: editor(true), host: switching });
			beginBlockContact(BLOCK_1);
			click(button!);
			infinite = atLift;
			endBlockContact(BLOCK_1);
			expect(boxes.map((b) => b?.locked), "premise: one unlock at the lift").toEqual([undefined]);
			return boxes[0]?.width;
		};
		const off = unlocked(false, false);
		const on = unlocked(true, true);
		expect(off! < on!, `premise: the pane caps the unlock with the canvas off (${off}) under on (${on})`).toBe(true);
		expect(unlocked(true, false), "switched off before the lift: the unlock kept the cap of the press").toBe(off);
		expect(unlocked(false, true), "switched on before the lift: the unlock kept the cap of the press").toBe(on);
	});

	it("W12: an unlock pressed during a stroke that runs past the bottom shows the fitted frame after the lift, in both panes", () => {
		const locked = { width: 600, height: 120, locked: true as const };
		const one = drawn(locked);
		const two = drawn(locked, { in: editor() });
		const hit = Hits.blockAt(view, ORIGIN.left + 20, ORIGIN.top + 20);
		expect(hit, "premise: the block is listed where it is drawn").not.toBeNull();
		(hit!.pen as unknown as { wet: () => null }).wet = () => null;
		const at = (dy: number, t: number) => ({ x: ORIGIN.left + 20 + dy / 4, y: ORIGIN.top + 20 + dy, pressure: 0.5, timestamp: t, tiltX: 0, tiltY: 0 });
		const contact = BlockPenContact.start(hit!, at(0, 0), { clientX: ORIGIN.left + 20, clientY: ORIGIN.top + 20, pointerType: "pen" }, 1, false);
		expect(contact, "premise: the drawn block takes the pen").not.toBeNull();
		click(one.button!);
		for (let i = 1; i <= 10; i++) contact!.move([at(i * 30, i * 8)]);
		contact!.lift();
		flush();
		const now = liveBlockPage(BLOCK_1)!;
		expect(now.strokes.length, "premise: the stroke is saved").toBe(2);
		expect(now.blockBox?.locked, "premise: the block is unlocked").toBeUndefined();
		expect(now.blockBox!.height, "premise: the fit holds the stroke past the old bottom").toBeGreaterThan(120);
		const fresh = drawn(now.blockBox!, { strokes: now.strokes, in: editor() });
		expect(one.wrap.style.height, "the first pane kept the locked frame after the lift").toBe(fresh.wrap.style.height);
		expect(two.wrap.style.height, "the second pane kept the locked frame after the lift").toBe(fresh.wrap.style.height);
		expect(one.button!.classes.has("is-locked"), "the button shows the lock").toBe(false);
	});
});
