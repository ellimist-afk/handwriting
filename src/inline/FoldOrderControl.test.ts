import { describe, expect, it, beforeEach } from "vitest";
import css from "../../styles.css?raw";
import postcss from "postcss";
import { dropAt, detectStripWidth, FoldOrderControl, previewStripHost, type DropZone } from "./FoldOrderControl";
import {
	DEFAULT_FOLD_ORDER,
	MobileTools,
	normalizeFoldOrder,
	setStripFoldOrder,
	setToolbarBlocks,
	type MobileToolsHost,
} from "./MobileTools";
import {
	derivedToolbarBlocks,
	FIXED_TOOL_IDS,
	moveBlock,
	normalizeToolbarBlocks,
	PEN_INK_TOGGLE,
	PEN_ONLY_TOGGLE,
	TOOLBAR_BLOCKS_CAP,
	trayIds,
	type ToolbarBlocks,
} from "./MobileToolsButtons";
import { overflowPlan, type StripItem } from "./StripOverflow";
import { markPenHardwareSeen, resetPenToolsForTest } from "./PenToolsMode";
import { resetPenOnlyForTest } from "./PenOnlyTouch";
import * as mobileTools from "./MobileTools";

interface ElOpts {
	cls?: string;
	text?: string;
	attr?: Record<string, string>;
}

class FakeWin {
	readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
	readonly frames: Array<() => void> = [];
	innerWidth = 0;
	requestAnimationFrame(cb: () => void): number {
		this.frames.push(cb);
		return this.frames.length;
	}
	addEventListener(type: string, fn: (ev: unknown) => void): void {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	removeEventListener(type: string, fn: (ev: unknown) => void): void {
		const list = this.listeners.get(type) ?? [];
		const at = list.indexOf(fn);
		if (at >= 0) list.splice(at, 1);
		this.listeners.set(type, list);
	}
	count(type: string): number {
		return (this.listeners.get(type) ?? []).length;
	}
	fire(type: string, ev: Record<string, unknown> = {}): void {
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
	}
}

class FakeDoc {
	readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
	readonly defaultView = new FakeWin();
	root: FakeEl | null = null;
	querySelector(sel: string): FakeEl | null {
		return this.root?.querySelectorAll(sel)[0] ?? null;
	}
	querySelectorAll(sel: string): FakeEl[] {
		return this.root?.querySelectorAll(sel) ?? [];
	}
	addEventListener(type: string, fn: (ev: unknown) => void): void {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	removeEventListener(type: string, fn: (ev: unknown) => void): void {
		const list = this.listeners.get(type) ?? [];
		const at = list.indexOf(fn);
		if (at >= 0) list.splice(at, 1);
		this.listeners.set(type, list);
	}
	count(type: string): number {
		return (this.listeners.get(type) ?? []).length;
	}
	fire(type: string, ev: Record<string, unknown> = {}): void {
		const event = {
			preventDefault: (): void => {},
			stopPropagation: (): void => {},
			pointerType: "mouse",
			...ev,
		};
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
	}
}

class FakeEl {
	children: FakeEl[] = [];
	readonly classes = new Set<string>();
	readonly attrs = new Map<string, string>();
	readonly dataset: Record<string, string> = {};
	readonly style: Record<string, string> & { setProperty(k: string, v: string): void };
	readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
	readonly captured: number[] = [];
	textContent = "";
	disabled = false;
	focused = false;
	hidden = false;
	offsetWidth = 0;
	readonly offsetLeft = 0;
	clientWidth = 0;
	parent: FakeEl | null = null;
	get parentElement(): FakeEl | null {
		return this.parent;
	}
	readonly classList = {
		add: (c: string): void => void this.classes.add(c),
		remove: (c: string): void => void this.classes.delete(c),
		contains: (c: string): boolean => this.classes.has(c),
		toggle: (c: string, on?: boolean): boolean => {
			const want = on ?? !this.classes.has(c);
			if (want) this.classes.add(c);
			else this.classes.delete(c);
			return want;
		},
	};

	constructor(
		readonly tag: string,
		readonly ownerDocument: FakeDoc,
		opts: ElOpts = {}
	) {
		const bag: Record<string, string> = {};
		this.style = Object.assign(bag, {
			setProperty: (k: string, v: string): void => void (bag[k] = v),
		}) as Record<string, string> & { setProperty(k: string, v: string): void };
		for (const c of (opts.cls ?? "").split(" ").filter(Boolean)) this.classes.add(c);
		for (const [k, v] of Object.entries(opts.attr ?? {})) this.attrs.set(k, v);
		if (opts.text !== undefined) this.textContent = opts.text;
	}

	createEl(tag: string, opts: ElOpts = {}): FakeEl {
		const el = new FakeEl(tag, this.ownerDocument, opts);
		el.parent = this;
		this.children.push(el);
		return el;
	}
	createDiv(opts: ElOpts = {}): FakeEl {
		return this.createEl("div", opts);
	}
	createSpan(opts: ElOpts = {}): FakeEl {
		return this.createEl("span", opts);
	}
	get firstChild(): FakeEl | null {
		return this.children[0] ?? null;
	}
	appendChild(node: FakeEl): FakeEl {
		node.parent?.detach(node);
		node.parent = this;
		this.children.push(node);
		return node;
	}
	insertBefore(node: FakeEl, ref: FakeEl | null): FakeEl {
		node.parent?.detach(node);
		node.parent = this;
		const at = ref ? this.children.indexOf(ref) : -1;
		if (at < 0) this.children.push(node);
		else this.children.splice(at, 0, node);
		return node;
	}
	private detach(node: FakeEl): void {
		const at = this.children.indexOf(node);
		if (at >= 0) this.children.splice(at, 1);
	}
	empty(): void {
		this.children = [];
		this.textContent = "";
	}
	remove(): void {
		this.parent?.detach(this);
		this.parent = null;
	}
	setText(t: string): void {
		this.children = [];
		this.textContent = t;
	}
	setCssStyles(styles: Record<string, string>): void {
		Object.assign(this.style, styles);
		const w = styles["width"];
		if (typeof w === "string" && w.endsWith("px")) {
			const n = Number.parseInt(w, 10);
			if (Number.isFinite(n)) {
				this.clientWidth = n;
				this.offsetWidth = n;
			}
		}
	}
	rect: { left: number; top: number; right: number; bottom: number } | null = null;
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
		const r = this.rect ?? { left: 0, top: 0, right: 0, bottom: 0 };
		return { ...r, width: r.right - r.left, height: r.bottom - r.top };
	}
	addClass(c: string): void {
		this.classes.add(c);
	}
	removeClass(c: string): void {
		this.classes.delete(c);
	}
	toggleClass(c: string, on: boolean): void {
		this.classList.toggle(c, on);
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
	}
	getAttribute(k: string): string | null {
		return this.attrs.get(k) ?? null;
	}
	removeAttribute(k: string): void {
		this.attrs.delete(k);
	}
	focus(): void {
		this.focused = true;
	}
	click(): void {
		this.fire("click");
	}
	setPointerCapture(id: number): void {
		this.captured.push(id);
	}
	releasePointerCapture(id: number): void {
		const at = this.captured.indexOf(id);
		if (at >= 0) this.captured.splice(at, 1);
	}
	querySelector(sel: string): FakeEl | null {
		for (const kid of this.children) {
			const hit = sel.startsWith(".") ? kid.classes.has(sel.slice(1)) : kid.tag === sel;
			if (hit) return kid;
			const deep = kid.querySelector(sel);
			if (deep) return deep;
		}
		return null;
	}
	querySelectorAll(sel: string): FakeEl[] {
		const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
		const hit = (el: FakeEl): boolean =>
			parts.some((p) => (p.startsWith(".") ? el.classes.has(p.slice(1)) : el.tag === p));
		const out: FakeEl[] = [];
		for (const kid of this.children) {
			if (hit(kid)) out.push(kid);
			out.push(...kid.querySelectorAll(sel));
		}
		return out;
	}
	closest(sel: string): FakeEl | null {
		const want = sel.startsWith(".") ? sel.slice(1) : sel;
		let at: FakeEl | null = this;
		while (at) {
			if (sel.startsWith(".") ? at.classes.has(want) : at.tag === want) return at;
			at = at.parent;
		}
		return null;
	}
	contains(node: unknown): boolean {
		if (node === this) return true;
		return this.children.some((kid) => kid.contains(node));
	}
	addEventListener(type: string, fn: (ev: unknown) => void): void {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	removeEventListener(type: string, fn: (ev: unknown) => void): void {
		const list = this.listeners.get(type) ?? [];
		const at = list.indexOf(fn);
		if (at >= 0) list.splice(at, 1);
		this.listeners.set(type, list);
	}
	fire(type: string, ev: Record<string, unknown> = {}): void {
		const event = {
			preventDefault: (): void => {},
			stopPropagation: (): void => {},
			pointerType: "mouse",
			target: this,
			currentTarget: this,
			...ev,
		};
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
		if (type === "pointerdown") this.parentElement?.fire(type, event);
	}
	spokenText(): string {
		const out: string[] = [this.textContent];
		for (const key of ["aria-label", "title"]) {
			const v = this.attrs.get(key);
			if (v !== undefined) out.push(v);
		}
		for (const kid of this.children) out.push(kid.spokenText());
		return out.filter(Boolean).join("\n");
	}

	all(cls: string): FakeEl[] {
		const out: FakeEl[] = [];
		for (const kid of this.children) {
			if (kid.classes.has(cls)) out.push(kid);
			out.push(...kid.all(cls));
		}
		return out;
	}
}

const PREVIEW_READS = {
	toolColor: () => "#123456",
	paletteFor: () => [],
	recordingOn: () => false,
};

const PEN = "handwriting:inline-tool-pen";
const LASSO = "handwriting:inline-tool-lasso";
const SPACE = "handwriting:inline-tool-space";
const PAN = "handwriting:inline-tool-pan";
const KEYBOARD = PEN_INK_TOGGLE;
const PEN_ONLY = PEN_ONLY_TOGGLE;
const DELETE = "handwriting:delete-selected-ink";
const COPY = "handwriting:copy-selected-ink";
const PASTE = "handwriting:paste-ink";
const UNDO = "editor:undo";
const REDO = "editor:redo";
const FIXED = [...FIXED_TOOL_IDS];
const arranged = (): ToolbarBlocks => ({ middle: [SPACE, DELETE, COPY, PASTE, UNDO, REDO], end: [PAN, KEYBOARD] });
const PEN_ROW = [SPACE, COPY, PASTE, DELETE, KEYBOARD, PAN, UNDO, REDO];
const NO_PEN_ROW = [SPACE, COPY, DELETE, PASTE, PAN, UNDO, REDO];

interface Harness {
	doc: FakeDoc;
	pane: FakeEl;
	resetHost: FakeEl;
	control: FoldOrderControl;
	applied: Array<ToolbarBlocks | null>;
	saved(): ToolbarBlocks | null;
	zone(name: "fixed" | "row" | "behind" | "tray"): string[];
	block(id: string): FakeEl;
}

function build(opts: { blocks?: unknown; order?: string[]; host?: MobileToolsHost } = {}): Harness {
	const doc = new FakeDoc();
	const pane = new FakeEl("div", doc);
	const resetHost = new FakeEl("div", doc);
	let order = normalizeFoldOrder(opts.order ?? []);
	let saved = normalizeToolbarBlocks(opts.blocks ?? null);
	setStripFoldOrder(order);
	setToolbarBlocks(saved);
	const applied: Array<ToolbarBlocks | null> = [];
	const control = new FoldOrderControl(pane as unknown as HTMLElement, {
		order: () => order,
		blocks: () => saved,
		apply: (b, folds) => {
			if (folds) setStripFoldOrder((order = normalizeFoldOrder(folds)));
			applied.push(b && { middle: [...b.middle], end: [...b.end] });
			saved = normalizeToolbarBlocks(b);
			setToolbarBlocks(saved);
		},
		corner: () => "top-right",
		previewHost: opts.host ?? previewStripHost(PREVIEW_READS),
		resetHost: resetHost as unknown as HTMLElement,
	});
	const zoneEl = (name: string): FakeEl | undefined => pane.all("handwriting-blocks-zone").find((z) => z.classes.has(`is-${name}`));
	const zone = (name: "fixed" | "row" | "behind" | "tray"): string[] =>
		(zoneEl(name)?.all("handwriting-blocks-block") ?? []).map((el) => el.dataset.commandId ?? el.getAttribute("aria-label") ?? "");
	const block = (id: string): FakeEl => {
		const el = pane.all("handwriting-blocks-block").find((b) => b.dataset.commandId === id);
		if (!el) throw new Error(`no block ${id}`);
		return el;
	};
	return { doc, pane, resetHost, control, applied, saved: () => saved, zone, block };
}

function layOut(h: Harness): void {
	let y = 0;
	for (const name of ["row", "tray"]) {
		const z = h.pane.all("handwriting-blocks-zone").find((el) => el.classes.has(`is-${name}`));
		if (!z) continue;
		const blocks = z.all("handwriting-blocks-block");
		z.rect = { left: 0, top: y, right: Math.max(1, blocks.length) * 40 + 40, bottom: y + 36 };
		blocks.forEach((b, i) => (b.rect = { left: i * 40, top: y, right: i * 40 + 36, bottom: y + 36 }));
		y += 200;
	}
}

function dragTo(h: Harness, id: string, x: number, y: number, opts: { escape?: boolean } = {}): void {
	layOut(h);
	const el = h.block(id);
	el.fire("pointerdown", { button: 0, pointerId: 7, clientX: 1, clientY: 1 });
	h.doc.fire("pointermove", { pointerId: 7, clientX: x, clientY: y });
	if (opts.escape) h.doc.fire("keydown", { key: "Escape" });
	else h.doc.fire("pointerup", { pointerId: 7, clientX: x, clientY: y, type: "pointerup" });
}

const at = (zone: "row" | "tray", i: number): [number, number] => [i * 40 + 5, { row: 0, tray: 200 }[zone] + 18];

function stripRow(host: MobileToolsHost = previewStripHost(PREVIEW_READS), supported?: ReadonlySet<string>): string[] {
	const doc = new FakeDoc();
	const pane = new FakeEl("div", doc);
	const strip = new MobileTools(pane as unknown as HTMLElement, host, { preview: true, supportedCommands: supported });
	const byEl = new Map(strip.buttons.map((b) => [b.el as unknown, b.spec.commandId]));
	const out = strip.rowOrder
		.map((el) => byEl.get(el) ?? ((el as unknown as FakeEl).classes.has("handwriting-mobile-tools-divider") ? "|" : ""))
		.filter(Boolean);
	strip.destroy();
	return out;
}

const buttonsOnly = (row: string[]): string[] => row.filter((x) => x !== "|");

beforeEach(() => {
	resetPenToolsForTest();
	resetPenOnlyForTest();
	setStripFoldOrder(DEFAULT_FOLD_ORDER);
	setToolbarBlocks(null);
});

describe("toolbar blocks, row 1: upgrade, any saved fold order, box unopened", () => {
	it("a file with no arrangement reads as unset, and junk reads as unset", () => {
		expect(normalizeToolbarBlocks(undefined)).toBeNull();
		expect(normalizeToolbarBlocks(null)).toBeNull();
		expect(normalizeToolbarBlocks([SPACE])).toBeNull();
		expect(normalizeToolbarBlocks({ middle: [SPACE] })).toBeNull();
		expect(normalizeToolbarBlocks("middle")).toBeNull();
	});

	it.each([
		["no pen ever seen", false, [] as string[], [PEN, "highlighter", "eraser", LASSO, "|", SPACE, COPY, DELETE, PASTE, PAN, "|", UNDO, REDO]],
		["pen seen, default order", true, [] as string[], [PEN, "highlighter", "eraser", LASSO, "|", SPACE, COPY, PASTE, DELETE, KEYBOARD, PAN, "|", UNDO, REDO]],
		["pen seen, redo first to fold", true, [REDO], [PEN, "highlighter", "eraser", LASSO, "|", SPACE, COPY, PASTE, DELETE, KEYBOARD, PAN, "|", UNDO, PEN_ONLY]],
		["pen seen, pan first to fold", true, [PAN], [PEN, "highlighter", "eraser", LASSO, "|", SPACE, COPY, PASTE, DELETE, KEYBOARD, REDO, "|", UNDO, PEN_ONLY]],
	])("unset (%s): today's buttons, button for button, with the two lines", (_name, pen, first, want) => {
		if (pen) markPenHardwareSeen();
		setStripFoldOrder(normalizeFoldOrder([PEN_ONLY, ...first].reverse()));
		const full = (id: string): string => (id === "highlighter" || id === "eraser" ? `handwriting:inline-tool-${id}` : id);
		expect(stripRow()).toEqual(want.map(full));
	});

	it("slides, which cannot carry pen only, keep every button they support and lose none to it", () => {
		markPenHardwareSeen();
		setStripFoldOrder(normalizeFoldOrder([REDO, PEN_ONLY]));
		const supported = new Set([PEN, "handwriting:inline-tool-highlighter", "handwriting:inline-tool-eraser", LASSO, PAN, UNDO, REDO]);
		expect(stripRow(previewStripHost(PREVIEW_READS), supported)).toEqual([
			PEN, "handwriting:inline-tool-highlighter", "handwriting:inline-tool-eraser", LASSO, "|", PAN, "|", UNDO, REDO,
		]);
	});

	it("opening the box writes nothing: no arrangement, and the fold order untouched", () => {
		markPenHardwareSeen();
		const h = build({ order: [REDO, PAN] });
		expect(h.applied).toEqual([]);
		expect(h.saved()).toBeNull();
		expect(h.zone("row")).toEqual([SPACE, COPY, PASTE, DELETE, KEYBOARD, PAN, UNDO, REDO]);
		h.control.destroy();
	});
});

function screen(h: Harness): string[] {
	const measure = h.pane.all("handwriting-blocks-measure")[0];
	for (const btn of measure?.all("handwriting-mobile-tool") ?? []) btn.offsetWidth = 42;
	h.doc.defaultView.innerWidth = 1400;
	h.doc.defaultView.fire("resize");
	const strip = (h.control as unknown as { strip: { face: FakeEl; buttons: Array<{ el: unknown; spec: { commandId: string } }> } }).strip;
	const byEl = new Map(strip.buttons.map((b) => [b.el, b.spec.commandId]));
	return strip.face.children.map((el) => byEl.get(el)).filter((id): id is string => id !== undefined);
}

describe("toolbar blocks: the toolbar shows its order", () => {
	it("set: middle then end as saved, whatever the fold order", () => {
		markPenHardwareSeen();
		const blocks = { middle: [REDO, SPACE, DELETE, COPY, PASTE, UNDO], end: [PAN, KEYBOARD] };
		const h = build({ blocks, order: [] });
		expect(screen(h)).toEqual([...FIXED, ...blocks.middle, ...blocks.end]);
		h.control.destroy();
	});

	it.each([
		["no pen ever seen", false, [] as string[]],
		["pen seen, default order", true, [] as string[]],
		["pen seen, redo first to fold", true, [REDO, PEN_ONLY]],
		["pen seen, pan first to fold", true, [PAN, PEN_ONLY]],
	])("unset (%s): the layout finds every button already built in its place", (_name, pen, order) => {
		if (pen) markPenHardwareSeen();
		const h = build({ order });
		expect(screen(h)).toEqual(buttonsOnly(stripRow()));
		h.control.destroy();
	});

	it("unset, box opened: the box draws the toolbar as it is on screen", () => {
		markPenHardwareSeen();
		const h = build({ order: [REDO, PAN] });
		expect([...FIXED, ...h.zone("row")]).toEqual(screen(h));
		h.control.destroy();
	});

	it("unset, first move: only the moved block changes place", () => {
		markPenHardwareSeen();
		const h = build({ order: [] });
		const before = screen(h);
		h.block(COPY).fire("keydown", { key: "ArrowLeft" });
		expect(h.saved()).not.toBeNull();
		const at = before.indexOf(COPY);
		const want = [...before];
		want.splice(at, 1);
		want.splice(at - 1, 0, COPY);
		expect(screen(h)).toEqual(want);
		h.control.destroy();
	});
});

describe("toolbar blocks, row 2: a block dragged along the toolbar", () => {
	it("saves the new order, and the strip builds it", () => {
		const h = build({ blocks: arranged() });
		dragTo(h, COPY, ...at("row", 0));
		expect(h.saved()?.middle).toEqual([COPY, SPACE, DELETE, PASTE, UNDO, REDO]);
		expect(buttonsOnly(stripRow()).slice(4, 6)).toEqual([COPY, SPACE]);
		h.control.destroy();
	});

	it("the four tools left of the first line are drawn, never picked up, and never move", () => {
		const h = build({ blocks: { middle: [PEN, LASSO, SPACE], end: [UNDO] } });
		expect(h.zone("fixed")).toHaveLength(4);
		for (const el of h.pane.all("handwriting-blocks-zone")[0]?.all("handwriting-blocks-block") ?? []) {
			expect(el.listeners.get("pointerdown") ?? []).toHaveLength(0);
		}
		expect(h.saved()?.middle).toEqual([SPACE]);
		expect(stripRow().slice(0, 5)).toEqual([...FIXED, "|"]);
		expect(moveBlock(arranged(), PEN, { zone: "row", index: 0 })).toEqual(arranged());
		h.control.destroy();
	});

	it("a drop over no zone, a tap, and Escape write nothing", () => {
		const h = build({ blocks: arranged() });
		dragTo(h, COPY, 900, 900);
		dragTo(h, COPY, 2, 2);
		dragTo(h, COPY, ...at("row", 0), { escape: true });
		expect(h.applied).toEqual([]);
		h.control.destroy();
	});
});

describe("toolbar blocks, row 3: drag off, drag back, Reset", () => {
	it("off goes to the tray, back lands where dropped, Reset gives the toolbar nobody arranged", () => {
		const h = build({ blocks: arranged() });
		dragTo(h, DELETE, ...at("tray", 0));
		expect(h.saved()?.middle).not.toContain(DELETE);
		expect(h.zone("tray")).toContain(DELETE);
		expect(buttonsOnly(stripRow())).not.toContain(DELETE);
		dragTo(h, DELETE, ...at("row", 4));
		expect(h.saved()?.middle).toEqual([SPACE, COPY, PASTE, UNDO, DELETE, REDO]);
		h.pane.all("handwriting-blocks-reset")[0]?.click();
		expect(h.saved()).toBeNull();
		expect(h.zone("row")).toEqual(NO_PEN_ROW);
		expect(buttonsOnly(stripRow())).toEqual([...FIXED, ...NO_PEN_ROW]);
		h.control.destroy();
	});

	it("Reset on an unset toolbar with a fold order of its own leaves it unset and writes the default fold order", () => {
		const h = build({ order: [REDO, PEN_ONLY] });
		expect(h.saved()).toBeNull();
		expect(mobileTools.foldOrder[0]).toBe(REDO);
		h.pane.all("handwriting-blocks-reset")[0]?.click();
		expect(h.applied).toEqual([null]);
		expect(mobileTools.foldOrder).toEqual(DEFAULT_FOLD_ORDER);
		expect(h.zone("row")).toEqual(NO_PEN_ROW);
		h.control.destroy();
	});

	it.each([
		["a pen was used", true, PEN_ROW],
		["no pen ever seen", false, NO_PEN_ROW],
	])("unset (%s): a button lifted and put back where it stood writes nothing", (_name, pen, row) => {
		if (pen) markPenHardwareSeen();
		const h = build({});
		expect(h.zone("row")).toEqual(row);
		dragTo(h, COPY, ...at("row", 1));
		expect(h.applied).toEqual([]);
		expect(h.zone("row")).toEqual(row);
		h.control.destroy();
	});

	it("the tray is every movable button neither list names, and is never saved", () => {
		expect(trayIds(arranged())).toEqual([PEN_ONLY, "handwriting:insert-block"]);
		expect(Object.keys(arranged()).sort()).toEqual(["end", "middle"]);
	});
});

describe("toolbar blocks, row 4: the second line", () => {
	it("stands before whichever two are last: a drop past them pushes the earlier one over it, and no button leaves the row", () => {
		markPenHardwareSeen();
		const h = build({ blocks: arranged() });
		const second = h.pane.all("handwriting-blocks-line").filter((l) => l.classes.has("is-second"));
		expect(second).toHaveLength(1);
		const after = (): string | undefined => {
			const kids = second[0]!.parent!.children;
			return kids.slice(kids.indexOf(second[0]!) + 1).find((k) => k.dataset.commandId !== undefined)?.dataset.commandId;
		};
		expect(after()).toBe(PAN);
		dragTo(h, PEN_ONLY, ...at("row", 8));
		expect(h.saved()).toEqual({ middle: [SPACE, DELETE, COPY, PASTE, UNDO, REDO, PAN], end: [KEYBOARD, PEN_ONLY] });
		expect(h.zone("tray")).toEqual([INSERT]);
		expect(after()).toBe(KEYBOARD);
		expect(stripRow().slice(-3)).toEqual(["|", KEYBOARD, PEN_ONLY]);
		dragTo(h, PEN_ONLY, ...at("row", 7));
		expect(h.saved()?.end).toEqual([PEN_ONLY, KEYBOARD]);
		h.control.destroy();
	});

	it("moves along when a last one is taken off, and the arrow keys go across it", () => {
		markPenHardwareSeen();
		expect(moveBlock(arranged(), PAN, { zone: "tray" })).toEqual({ middle: [SPACE, DELETE, COPY, PASTE, UNDO], end: [REDO, KEYBOARD] });
		const h = build({ blocks: arranged() });
		h.block(REDO).fire("keydown", { key: "ArrowRight" });
		expect(h.saved()).toEqual({ middle: [SPACE, DELETE, COPY, PASTE, UNDO, PAN], end: [REDO, KEYBOARD] });
		h.block(REDO).fire("keydown", { key: "ArrowLeft" });
		expect(h.saved()).toEqual(arranged());
		h.control.destroy();
	});

	it.each([
		["two left", { middle: [], end: [UNDO, REDO] }, ["|", UNDO, REDO], [false, true]],
		["one left", { middle: [], end: [UNDO] }, ["|", UNDO], [false, true]],
		["none left", { middle: [], end: [] }, [], [true, true]],
		["three left", { middle: [COPY], end: [UNDO, REDO] }, ["|", COPY, "|", UNDO, REDO], [false, false]],
	] as const)("%s: the box draws the lines the note's toolbar draws", (_name, blocks, want, off) => {
		const h = build({ blocks });
		expect(stripRow().slice(4)).toEqual(want);
		expect(h.pane.all("handwriting-blocks-line").map((l) => l.classes.has("is-off"))).toEqual(off);
		expect(h.zone("row")).toEqual(want.filter((x) => x !== "|"));
		h.control.destroy();
	});

	it("an order saved with one button after the line is read as it is, and a move that changes nothing does not write it again", () => {
		markPenHardwareSeen();
		const old = { middle: [SPACE, COPY, PASTE], end: [PAN] };
		const h = build({ blocks: old });
		expect(h.saved()).toEqual(old);
		expect(stripRow().slice(4)).toEqual(["|", SPACE, COPY, PASTE, "|", PAN]);
		dragTo(h, COPY, ...at("row", 1));
		expect(h.applied).toEqual([]);
		h.control.destroy();
	});

	it("end holds two: a file with more keeps every button, the extras at the end of the middle", () => {
		expect(normalizeToolbarBlocks({ middle: [SPACE], end: [PAN, KEYBOARD, UNDO] })).toEqual({
			middle: [SPACE, UNDO],
			end: [PAN, KEYBOARD],
		});
	});
});

describe("toolbar blocks, row 5: a small screen", () => {
	it("folds one button at a time in the saved fold order, and the box puts exactly those behind More", () => {
		const h = build({ blocks: arranged() });
		const measure = h.pane.all("handwriting-blocks-measure")[0];
		for (const btn of measure?.all("handwriting-mobile-tool") ?? []) btn.offsetWidth = 42;
		h.doc.defaultView.innerWidth = 390;
		h.doc.defaultView.fire("resize");
		const strip = (h.control as unknown as { strip: { foldedIds: string[] } }).strip;
		const folded = strip.foldedIds;
		expect(folded.length).toBeGreaterThan(0);
		const order = normalizeFoldOrder([]).filter((id) => buttonsOnly(stripRow()).includes(id));
		expect([...folded].sort()).toEqual(order.slice(0, folded.length).sort());
		const arrowed = h.pane.all("handwriting-blocks-block").filter((b) => b.classes.has("is-folding")).map((b) => b.dataset.commandId);
		expect(arrowed.sort()).toEqual([...folded].sort());
		expect(h.zone("behind").sort()).toEqual([...folded].sort());
		for (const id of folded) expect(h.zone("row")).not.toContain(id);
		h.control.destroy();
	});

});

describe("toolbar blocks, row 6: every block on", () => {
	it("no cap: every movable button is built, and none is out of reach", () => {
		markPenHardwareSeen();
		const all = { middle: [SPACE, PAN, KEYBOARD, PEN_ONLY, DELETE, COPY, PASTE], end: [UNDO, REDO] };
		setToolbarBlocks(all);
		expect(buttonsOnly(stripRow())).toEqual([...FIXED, ...all.middle, ...all.end]);
		const items: StripItem[] = buttonsOnly(stripRow()).map((id) => ({ id, width: 42 }));
		const demote = normalizeFoldOrder([]);
		const plan = overflowPlan({ available: 390, fixed: 0, items, chevron: 42, demote });
		expect(plan.moved.every((id) => demote.includes(id))).toBe(true);
		const onRow = items.map((i) => i.id).filter((id) => !plan.moved.includes(id));
		expect(new Set([...onRow, ...plan.moved]).size).toBe(items.length);
	});

	it("the only limit is the junk guard, far past every button there is", () => {
		const many = Array.from({ length: 40 }, (_, i) => `x-${i}`);
		const out = normalizeToolbarBlocks({ middle: many, end: [] });
		expect(out?.middle).toHaveLength(TOOLBAR_BLOCKS_CAP);
		expect(TOOLBAR_BLOCKS_CAP).toBeGreaterThan(derivedToolbarBlocks(null, normalizeFoldOrder([]), () => true).middle.length + 10);
	});
});

describe("toolbar blocks, row 7: the keyboard", () => {
	it("left and right move; down takes it off; up puts it back in its spot; the other key undoes", () => {
		const h = build({ blocks: arranged() });
		h.block(COPY).fire("keydown", { key: "ArrowLeft" });
		expect(h.saved()?.middle).toEqual([SPACE, COPY, DELETE, PASTE, UNDO, REDO]);
		h.block(COPY).fire("keydown", { key: "ArrowRight" });
		expect(h.saved()?.middle).toEqual(arranged().middle);
		h.block(PASTE).fire("keydown", { key: "ArrowDown" });
		expect(h.zone("tray")).toContain(PASTE);
		h.block(PASTE).fire("keydown", { key: "ArrowUp" });
		expect(h.saved()).toEqual(arranged());
		expect(h.block(PASTE).focused).toBe(true);
		h.control.destroy();
	});
});

describe("toolbar blocks, row 8: a settings file from this build read by 1.5.5", () => {
	it("adds one plain key and leaves the fold order and every other setting as they were", () => {
		const before = { stripFoldOrder: normalizeFoldOrder([REDO]), toolbarCorner: "top-right", other: { a: 1 } };
		const after = { ...before, toolbarBlocks: normalizeToolbarBlocks(moveBlock(derivedToolbarBlocks(REDO, normalizeFoldOrder([REDO]), () => true), COPY, { zone: "tray" })) };
		const read = JSON.parse(JSON.stringify(after)) as Record<string, unknown>;
		expect(Object.keys(read).sort()).toEqual([...Object.keys(before), "toolbarBlocks"].sort());
		for (const key of Object.keys(before)) expect(read[key]).toEqual((before as Record<string, unknown>)[key]);
		const kept = read["toolbarBlocks"] as Record<string, unknown>;
		expect(Object.keys(kept).sort()).toEqual(["end", "middle"]);
	});

	it("a move never writes the fold order; Reset puts its default back", () => {
		const order = normalizeFoldOrder([REDO, PEN_ONLY]);
		const h = build({ blocks: arranged(), order });
		dragTo(h, COPY, ...at("tray", 0));
		expect(mobileTools.foldOrder).toEqual(order);
		expect(mobileTools.foldOrder[0]).toBe(REDO);
		h.pane.all("handwriting-blocks-reset")[0]?.click();
		expect(h.applied).toHaveLength(2);
		expect(mobileTools.foldOrder).toEqual(DEFAULT_FOLD_ORDER);
		h.control.destroy();
	});
});

describe("toolbar blocks: the first write follows the device in hand", () => {
	it("a fold order with redo first, on a device with no pen: the box shows redo where the screen does, and the first move keeps it", () => {
		const h = build({ order: [REDO, PEN_ONLY] });
		const row = buttonsOnly(stripRow());
		expect(row).toEqual([...FIXED, SPACE, COPY, DELETE, PASTE, PAN, UNDO, REDO]);
		expect([...FIXED, ...h.zone("row")]).toEqual(row);
		expect(h.zone("tray")).not.toContain(REDO);
		h.block(COPY).fire("keydown", { key: "ArrowLeft" });
		expect(h.saved()).toEqual({ middle: [COPY, SPACE, KEYBOARD, PEN_ONLY, DELETE, PASTE, PAN], end: [UNDO, REDO] });
		expect(buttonsOnly(stripRow())).toEqual([...FIXED, COPY, SPACE, DELETE, PASTE, PAN, UNDO, REDO]);
		h.control.destroy();
	});

	it("then a pen device builds what was saved: redo on, pen only at its table place", () => {
		const h = build({ order: [REDO, PEN_ONLY] });
		h.block(COPY).fire("keydown", { key: "ArrowLeft" });
		h.control.destroy();
		markPenHardwareSeen();
		expect(buttonsOnly(stripRow())).toEqual([...FIXED, COPY, SPACE, KEYBOARD, PEN_ONLY, DELETE, PASTE, PAN, UNDO, REDO]);
	});
});

describe("toolbar blocks: where a drop lands", () => {
	const box = (left: number, top: number): { left: number; top: number; right: number; bottom: number } => ({ left, top, right: left + 36, bottom: top + 36 });
	const zones: DropZone[] = [
		{ zone: "row", rect: { left: 0, top: 0, right: 200, bottom: 80 }, items: [{ id: "a", rect: box(0, 0) }, { id: "b", rect: box(40, 0) }, { id: "c", rect: box(0, 40) }] },
		{ zone: "tray", rect: { left: 0, top: 100, right: 200, bottom: 200 }, items: [] },
	];

	it("reads wrapped rows top to bottom, and the tray as one place", () => {
		expect(dropAt(10, 10, zones)).toEqual({ zone: "row", before: "a" });
		expect(dropAt(30, 10, zones)).toEqual({ zone: "row", before: "b" });
		expect(dropAt(120, 10, zones)).toEqual({ zone: "row", before: "c" });
		expect(dropAt(120, 60, zones)).toEqual({ zone: "row", before: null });
		expect(dropAt(50, 150, zones)).toEqual({ zone: "tray", before: null });
		expect(dropAt(500, 500, zones)).toBeNull();
	});
});

describe("detectStripWidth", () => {
	it("never measures the control's OWN bar, which wears the strip's class", () => {
		const doc = new FakeDoc();
		const win = new FakeWin();
		win.innerWidth = 1024;
		const control = new FakeEl("div", doc, { cls: "handwriting-fold-order" });
		const row = control.createDiv({ cls: "handwriting-fold-fixed-row" });
		row.clientWidth = 568;
		row.createDiv({ cls: "handwriting-mobile-tools handwriting-fold-fixed-bar" });
		const pane = control.createDiv({ cls: "handwriting-fold-preview-pane" });
		pane.clientWidth = 380;
		pane.createDiv({ cls: "handwriting-mobile-tools" });
		doc.root = control;
		expect(detectStripWidth(doc as unknown as Document, win as unknown as Window)).toBe(1024);
	});

	it("measures a REAL strip's pane when there is one", () => {
		const doc = new FakeDoc();
		const win = new FakeWin();
		win.innerWidth = 1024;
		const body = new FakeEl("div", doc);
		const control = body.createDiv({ cls: "handwriting-fold-order" });
		const row = control.createDiv({ cls: "handwriting-fold-fixed-row" });
		row.clientWidth = 568;
		row.createDiv({ cls: "handwriting-mobile-tools handwriting-fold-fixed-bar" });
		const editorPane = body.createDiv({ cls: "cm-host" });
		editorPane.clientWidth = 742;
		editorPane.createDiv({ cls: "handwriting-mobile-tools" });
		doc.root = body;
		expect(detectStripWidth(doc as unknown as Document, win as unknown as Window)).toBe(742);
	});

	it("falls back to the window when nothing in the tree can be measured", () => {
		const doc = new FakeDoc();
		const win = new FakeWin();
		win.innerWidth = 812;
		expect(detectStripWidth(doc as unknown as Document, win as unknown as Window)).toBe(812);
	});

	it("answers 0 rather than throwing when there is no window either", () => {
		expect(detectStripWidth(new FakeDoc() as unknown as Document, null)).toBe(0);
	});
});

const INSERT = "handwriting:insert-block";
const BOARD_COMMANDS = new Set(["handwriting:inline-tool-pen", "handwriting:inline-tool-highlighter", "handwriting:inline-tool-eraser", UNDO, REDO]);
const SLIDES_COMMANDS = new Set([...BOARD_COMMANDS, "handwriting:slides-clear-current", "handwriting:slides-clear-all"]);

function notePane(can: () => boolean): { host: MobileToolsHost; ran: string[]; focus: boolean[] } {
	const ran: string[] = [];
	const focus: boolean[] = [];
	const host = {
		...previewStripHost(PREVIEW_READS),
		canInsertBlock: can,
		exec: (id: string) => void ran.push(id),
		setEditorFocus: (focused: boolean) => void focus.push(focused),
	} as MobileToolsHost;
	return { host, ran, focus };
}

function noBlockHost(): MobileToolsHost {
	const { canInsertBlock: _none, ...rest } = previewStripHost(PREVIEW_READS) as MobileToolsHost & { canInsertBlock?: unknown };
	void _none;
	return rest as MobileToolsHost;
}

function standingStrip(host: MobileToolsHost, supported?: ReadonlySet<string>): MobileTools {
	const pane = new FakeEl("div", new FakeDoc());
	return new MobileTools(pane as unknown as HTMLElement, host, { preview: true, supportedCommands: supported });
}

const buttonOf = (strip: MobileTools, id: string): FakeEl | undefined =>
	strip.buttons.find((b) => b.spec.commandId === id)?.el as unknown as FakeEl | undefined;

const WITH_INSERT: ToolbarBlocks = { middle: [SPACE, DELETE, COPY, PASTE, UNDO, REDO, INSERT], end: [PAN, KEYBOARD] };

describe("the Insert handwriting block button: where it starts", () => {
	it("a fresh install and Reset leave it in the tray, beside pen only, and off the toolbar", () => {
		markPenHardwareSeen();
		const h = build({});
		expect(h.zone("tray")).toEqual([PEN_ONLY, INSERT]);
		expect(h.zone("row")).not.toContain(INSERT);
		expect(h.block(INSERT).spokenText()).toContain("Insert handwriting block");
		expect(buttonsOnly(stripRow(notePane(() => true).host))).not.toContain(INSERT);

		h.block(INSERT).fire("keydown", { key: "ArrowUp" });
		const on = { middle: [SPACE, COPY, PASTE, DELETE, KEYBOARD, PAN, INSERT], end: [UNDO, REDO] };
		expect(h.saved()).toEqual(on);
		expect(h.zone("tray")).toEqual([PEN_ONLY]);
		expect(buttonsOnly(stripRow(notePane(() => true).host))).toEqual([...FIXED, ...on.middle, ...on.end]);

		h.pane.all("handwriting-blocks-reset")[0]?.click();
		expect(h.saved()).toBeNull();
		expect(h.zone("tray")).toEqual([PEN_ONLY, INSERT]);
		expect(buttonsOnly(stripRow(notePane(() => true).host))).not.toContain(INSERT);
		h.control.destroy();
	});

	it("an upgrade, nothing arranged: the tray offers it, the toolbar has the buttons it had, and nothing is written", () => {
		for (const pen of [false, true]) {
			for (const order of [[], [REDO], [PAN], [KEYBOARD, PEN_ONLY], [SPACE, PASTE, COPY]]) {
				resetPenToolsForTest();
				if (pen) markPenHardwareSeen();
				const h = build({ order });
				const at = `pen ${pen}, fold order ${JSON.stringify(order)}`;
				expect(h.zone("tray"), at).toContain(INSERT);
				expect(h.zone("row"), at).not.toContain(INSERT);
				expect(stripRow(notePane(() => true).host), at).toEqual(stripRow(noBlockHost()));
				expect(h.applied, at).toEqual([]);
				expect(h.saved(), at).toBeNull();
				h.control.destroy();
			}
		}
	});

	it("the first move from an unset toolbar writes the toolbar on screen, without it", () => {
		markPenHardwareSeen();
		const h = build({});
		h.block(PASTE).fire("keydown", { key: "ArrowDown" });
		expect(h.applied).toHaveLength(1);
		expect(h.saved()).not.toBeNull();
		expect([...h.saved()!.middle, ...h.saved()!.end]).not.toContain(INSERT);
		expect(h.zone("tray")).toContain(INSERT);
		h.control.destroy();
	});

	it("putting it on writes no fold order, and it is not a button that folds", () => {
		const before = [...mobileTools.foldOrder];
		const h = build({ blocks: arranged() });
		h.block(INSERT).fire("keydown", { key: "ArrowUp" });
		expect([...mobileTools.foldOrder]).toEqual(before);
		expect(normalizeFoldOrder([INSERT])).not.toContain(INSERT);
		expect(trayIds(arranged())).toContain(INSERT);
		h.control.destroy();
	});

	it("a saved arrangement keeps its place through a load", () => {
		expect(normalizeToolbarBlocks(JSON.parse(JSON.stringify(WITH_INSERT)))).toEqual(WITH_INSERT);
		expect(trayIds(WITH_INSERT)).toEqual([PEN_ONLY]);
		expect(moveBlock(WITH_INSERT, INSERT, { zone: "tray" })).toEqual(arranged());
	});
});

describe("the Insert handwriting block button: on the toolbar", () => {
	beforeEach(() => {
		markPenHardwareSeen();
		setToolbarBlocks(WITH_INSERT);
	});

	it("a note pane builds it, and a tap runs that pane's own insert once", () => {
		for (const pointerType of ["touch", "pen", "mouse"]) {
			const pane = notePane(() => true);
			const strip = standingStrip(pane.host);
			const button = buttonOf(strip, INSERT);
			expect(button, pointerType).toBeDefined();
			strip.refreshNow();
			expect(button!.classes.has("is-disabled"), pointerType).toBe(false);
			button!.fire("click", { pointerType });
			expect(pane.ran, pointerType).toEqual([INSERT]);
			strip.destroy();
		}
	});

	it("phone and tablet: the tap asks for no keyboard and takes no focus", () => {
		for (const pointerType of ["touch", "pen"]) {
			const pane = notePane(() => true);
			const strip = standingStrip(pane.host);
			const button = buttonOf(strip, INSERT);
			expect(button, pointerType).toBeDefined();
			let prevented = 0;
			button!.fire("pointerdown", { pointerType, preventDefault: () => void prevented++ });
			button!.fire("click", { pointerType });
			expect(prevented, pointerType).toBeGreaterThan(0);
			expect(pane.focus, pointerType).toEqual([]);
			expect(button!.focused, pointerType).toBe(false);
			expect(pane.ran, pointerType).toEqual([INSERT]);
			strip.destroy();
		}
	});

	it("Reading view: the pane's note takes no block, so the button is dimmed and a tap does nothing", () => {
		const pane = notePane(() => false);
		const strip = standingStrip(pane.host);
		const button = buttonOf(strip, INSERT);
		expect(button).toBeDefined();
		strip.refreshNow();
		expect(button!.classes.has("is-disabled")).toBe(true);
		button!.fire("click", { pointerType: "touch" });
		expect(pane.ran).toEqual([]);
		strip.destroy();
	});

	it("a PDF, a board and slides build no such button, though the arrangement names it", () => {
		const surfaces: Array<[string, MobileToolsHost, ReadonlySet<string> | undefined]> = [
			["PDF", noBlockHost(), undefined],
			["board", noBlockHost(), BOARD_COMMANDS],
			["slides", noBlockHost(), SLIDES_COMMANDS],
			["board list on a note host", notePane(() => true).host, BOARD_COMMANDS],
			["slides list on a note host", notePane(() => true).host, SLIDES_COMMANDS],
		];
		for (const [name, host, supported] of surfaces) {
			expect(buttonsOnly(stripRow(host, supported)), name).not.toContain(INSERT);
		}
		expect(buttonsOnly(stripRow(notePane(() => true).host))).toContain(INSERT);
	});

	it("a toolbar is rebuilt when the button is taken off or put on, and left alone otherwise", () => {
		const strip = standingStrip(notePane(() => true).host);
		expect(strip.stale()).toBe(false);
		setToolbarBlocks(arranged());
		expect(strip.stale()).toBe(true);
		strip.destroy();

		setToolbarBlocks(null);
		const unset = standingStrip(notePane(() => true).host);
		expect(buttonOf(unset, INSERT)).toBeUndefined();
		expect(unset.stale()).toBe(false);
		expect(stripButtonFaceLabel(INSERT)).toBe("Insert handwriting block");
		unset.destroy();
	});
});

function stripButtonFaceLabel(id: string): string | null {
	return mobileTools.stripButtonFace(id)?.label ?? null;
}

function popupsOver(el: FakeEl): string[] {
	const out: string[] = [];
	const walk = (at: FakeEl): void => {
		let from: FakeEl | null = at;
		while (from && from.getAttribute("aria-label") === null) from = from.parent;
		const label = from?.getAttribute("aria-label");
		if (label) out.push(label);
		const title = at.getAttribute("title");
		if (title) out.push(title);
		for (const kid of at.children) walk(kid);
	};
	walk(el);
	return [...new Set(out)];
}

function spokenName(h: Harness, el: FakeEl): string {
	const ids = el.getAttribute("aria-labelledby");
	if (ids) {
		const byId = (id: string): FakeEl | undefined => {
			const find = (at: FakeEl): FakeEl | undefined =>
				at.getAttribute("id") === id ? at : at.children.map(find).find((x) => x !== undefined);
			return find(h.pane);
		};
		return ids.split(" ").map((id) => byId(id)?.textContent ?? "").join(" ");
	}
	return el.getAttribute("aria-label") ?? "";
}

describe("the Toolbar buttons box: a block's popup shows its name only", () => {
	const narrow = (): Harness => {
		markPenHardwareSeen();
		const h = build({ blocks: arranged() });
		const measure = h.pane.all("handwriting-blocks-measure")[0];
		for (const btn of measure?.all("handwriting-mobile-tool") ?? []) btn.offsetWidth = 42;
		h.doc.defaultView.innerWidth = 390;
		h.doc.defaultView.fire("resize");
		return h;
	};
	const oneOfEach = (h: Harness): Array<[string, FakeEl]> => {
		const blocks = h.pane.all("handwriting-blocks-block").filter((b) => b.dataset.commandId !== undefined);
		const row = blocks.find((b) => b.parent?.classes.has("is-row"));
		const more = blocks.find((b) => b.classes.has("is-folding"));
		const off = h.block(INSERT);
		expect(row && more && off).toBeTruthy();
		return [["toolbar row", row!], ["behind More", more!], ["off the toolbar", off]];
	};

	it("the toolbar row, behind More, and off the toolbar: the popup is the button's name", () => {
		const h = narrow();
		for (const [where, el] of oneOfEach(h)) {
			const name = stripButtonFaceLabel(el.dataset.commandId!)!;
			expect(popupsOver(el), where).toEqual([name]);
		}
		expect(popupsOver(h.block(INSERT))).toEqual(["Insert handwriting block"]);
		h.control.destroy();
	});

	it("after a move the popup is still the name only", () => {
		const h = narrow();
		h.block(INSERT).fire("keydown", { key: "ArrowUp" });
		expect(popupsOver(h.block(INSERT))).toEqual(["Insert handwriting block"]);
		h.block(INSERT).fire("keydown", { key: "ArrowDown" });
		expect(popupsOver(h.block(INSERT))).toEqual(["Insert handwriting block"]);
		h.control.destroy();
	});

	it("a screen reader still hears the name, where it is, and the keys", () => {
		const h = narrow();
		const want: Record<string, (name: string) => string> = {
			"toolbar row": (name) => `${name}. Press left or right to move it, down to take it off.`,
			"behind More": (name) => `${name}, behind More on this screen. Press left or right to move it, down to take it off.`,
			"off the toolbar": (name) => `${name}, not on the toolbar. Press up to put it back.`,
		};
		for (const [where, el] of oneOfEach(h)) {
			const name = stripButtonFaceLabel(el.dataset.commandId!)!;
			expect(spokenName(h, el), where).toBe(want[where]!(name));
		}
		h.block(INSERT).fire("keydown", { key: "ArrowUp" });
		expect(spokenName(h, h.block(INSERT))).toMatch(/^Insert handwriting block[.,] .*Press left or right to move it, down to take it off\.$/);
		h.control.destroy();
	});
});

function treeOrder(root: FakeEl): FakeEl[] {
	const out: FakeEl[] = [];
	const walk = (at: FakeEl): void => {
		out.push(at);
		for (const kid of at.children) walk(kid);
	};
	walk(root);
	return out;
}

describe("the Toolbar buttons box: Reset to default", () => {
	it("sits below the toolbar preview and the lists, in the box, not in the row's header", () => {
		const h = build({ blocks: arranged() });
		const reset = h.pane.all("handwriting-blocks-reset")[0];
		expect(reset).toBeDefined();
		expect(h.resetHost.all("handwriting-blocks-reset")).toHaveLength(0);
		const order = treeOrder(h.pane);
		const bar = h.pane.all("handwriting-blocks-bar")[0]!;
		const tray = h.pane.all("handwriting-blocks-zone").find((z) => z.classes.has("is-tray"))!;
		expect(order.indexOf(reset!)).toBeGreaterThan(order.indexOf(bar));
		expect(order.indexOf(reset!)).toBeGreaterThan(order.indexOf(tray));
		expect(reset!.textContent).toBe("Reset to default");
		h.control.destroy();
	});

	it("greyed with nothing arranged, on after one move, greyed again after a press", () => {
		const h = build({});
		const reset = (): FakeEl => h.pane.all("handwriting-blocks-reset")[0]!;
		expect(reset().disabled).toBe(true);
		h.block(COPY).fire("keydown", { key: "ArrowLeft" });
		expect(reset().disabled).toBe(false);
		reset().click();
		expect(h.saved()).toBeNull();
		expect(reset().disabled).toBe(true);
		dragTo(h, COPY, ...at("row", 0));
		expect(reset().disabled).toBe(false);
		h.control.destroy();
	});

	it("on where the row is the default but the fold order is not, greyed after a press", () => {
		const h = build({ order: [REDO, PEN_ONLY] });
		expect(h.zone("row")).toEqual(NO_PEN_ROW);
		const reset = h.pane.all("handwriting-blocks-reset")[0]!;
		expect(reset.disabled).toBe(false);
		reset.click();
		expect(reset.disabled).toBe(true);
		h.control.destroy();
	});

	it("on for a toolbar never arranged that an own fold order makes differ from the default", () => {
		markPenHardwareSeen();
		const h = build({ order: [REDO, PEN_ONLY] });
		expect(h.zone("row")).toEqual([...PEN_ROW.slice(0, -1), PEN_ONLY]);
		expect(h.pane.all("handwriting-blocks-reset")[0]?.disabled).toBe(false);
		h.control.destroy();
	});
});

describe("the Toolbar buttons box: the toolbar preview is one row", () => {
	it("never wraps, on a computer or a phone", () => {
		const root = postcss.parse(css);
		const wraps: string[] = [];
		root.walkRules(/handwriting-blocks-(bar|zone)/, (rule) => {
			rule.walkDecls("flex-wrap", (d) => {
				if (d.value === "wrap" && !/is-(tray|behind)/.test(rule.selector)) wraps.push(`${rule.selector} { flex-wrap: wrap }`);
			});
			rule.walkDecls("display", (d) => {
				if (d.value === "contents") wraps.push(`${rule.selector} { display: contents }`);
			});
		});
		expect(wraps).toEqual([]);
	});
});

describe("the Toolbar buttons box: a drag opens a gap where the block will land", () => {
	it("one gap over the row, before the block it lands before; none off the row, and none after the drop", () => {
		const h = build({ blocks: arranged() });
		layOut(h);
		const middle = h.pane.all("handwriting-blocks-zone").find((z) => z.classes.has("is-row"))!;
		const open = (): FakeEl[] => middle.children.filter((k) => k.classes.has("handwriting-blocks-gap") && k.classes.has("is-open"));
		const after = (gap: FakeEl): string | undefined => {
			const kids = gap.parent!.children;
			return kids.slice(kids.indexOf(gap) + 1).find((k) => k.dataset.commandId !== undefined && !k.classes.has("is-dragging"))?.dataset.commandId;
		};
		const lifted = h.block(INSERT);
		lifted.fire("pointerdown", { button: 0, pointerId: 7, clientX: 5, clientY: 218 });
		h.doc.fire("pointermove", { pointerId: 7, clientX: 85, clientY: 18 });
		expect(lifted.classes.has("is-dragging")).toBe(true);
		expect(open()).toHaveLength(1);
		expect(after(open()[0]!)).toBe(COPY);
		h.doc.fire("pointermove", { pointerId: 7, clientX: 5, clientY: 18 });
		expect(open()).toHaveLength(1);
		expect(after(open()[0]!)).toBe(SPACE);
		h.doc.fire("pointermove", { pointerId: 7, clientX: 900, clientY: 900 });
		expect(open()).toHaveLength(0);
		h.doc.fire("pointermove", { pointerId: 7, clientX: 85, clientY: 18 });
		h.doc.fire("pointerup", { pointerId: 7, clientX: 85, clientY: 18, type: "pointerup" });
		expect(h.saved()?.middle).toEqual([SPACE, DELETE, INSERT, COPY, PASTE, UNDO, REDO]);
		expect(h.pane.all("handwriting-blocks-gap")).toHaveLength(0);
		expect(h.pane.all("handwriting-blocks-hold")).toHaveLength(0);
		expect(lifted.classes.has("is-dragging")).toBe(false);
		expect(lifted.style["left"] ?? "").toBe("");
		h.control.destroy();
	});
});
