import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const g = globalThis as unknown as Record<string, unknown>;
class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
g.window ??= globalThis;
g.MutationObserver ??= NoopObserver;
g.ResizeObserver ??= NoopObserver;

import { editorInfoField, Platform } from "obsidian";
import { mountBoardTools } from "../board/BoardTools";
import type { BoardToolsTarget } from "../board/BoardController";
import HandwritingPlugin from "../main";
import { PageIdIndex } from "../model/PageIdIndex";
import { PdfInkController } from "../pdf/PdfInkController";
import { HandwritingSettingTab } from "../settings/HandwritingSettingTab";
import { DEFAULT_SETTINGS } from "../settings/SettingsModel";
import type { SlidesActions } from "../slides/SlidesActions";
import { mountSlidesTools } from "../slides/SlidesTools";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { getInlineTool, InkOverlayPlugin, instances } from "./InkOverlay";
import { endStrokeSurfaces, hideCursorSurfaces } from "./InkOverlayToolState";
import { DEFAULT_FOLD_ORDER, liveStrips, type MobileTools, onStripFoldOrderChange, setStripFoldOrder, setToolbarBlocks } from "./MobileTools";
import { BUTTONS, PEN_INK_TOGGLE, type ToolbarBlocks } from "./MobileToolsButtons";
import { markPenSeen, penToolsListenerCountForTest, resetPenToolsForTest, setPenToolsMode } from "./PenToolsMode";

const PEN = "handwriting:inline-tool-pen";
const HIGHLIGHTER = "handwriting:inline-tool-highlighter";
const ERASER = "handwriting:inline-tool-eraser";
const LASSO = "handwriting:inline-tool-lasso";
const SPACE = "handwriting:inline-tool-space";
const PAN = "handwriting:inline-tool-pan";
const DELETE = "handwriting:delete-selected-ink";
const COPY = "handwriting:copy-selected-ink";
const PASTE = "handwriting:paste-ink";
const UNDO = "editor:undo";
const REDO = "editor:redo";
const CLEAR = "clear this slide";
const CLEAR_ALL = "clear every slide";

const SETTINGS_FILE = ".obsidian/plugins/handwriting/data.json";
const SAVED: ToolbarBlocks = { middle: [REDO, COPY, SPACE, UNDO], end: [PEN_INK_TOGGLE, DELETE] };
const OTHER: ToolbarBlocks = { middle: [REDO, SPACE], end: [UNDO, PAN] };
const OLD_FOLDS = [SPACE, REDO, PEN_INK_TOGGLE, COPY, PASTE, PAN];

type Kind = "note" | "PDF" | "board" | "presentation";
const KINDS: Kind[] = ["note", "PDF", "board", "presentation"];
const PLACED = {
	note: (ids: string[]) => [PEN, HIGHLIGHTER, ERASER, LASSO, ...ids],
	PDF: (ids: string[]) => [PEN, HIGHLIGHTER, ERASER, LASSO, ...ids],
	board: (ids: string[]) => [PEN, HIGHLIGHTER, ERASER, ...ids.filter((id) => id === UNDO || id === REDO)],
	presentation: (ids: string[]) => [PEN, HIGHLIGHTER, ERASER, ...ids.filter((id) => id === UNDO || id === REDO), CLEAR, CLEAR_ALL],
};
const AS_SAVED = [REDO, COPY, SPACE, UNDO, PEN_INK_TOGGLE, DELETE];
const BY_DEFAULT = [SPACE, COPY, PASTE, DELETE, PEN_INK_TOGGLE, PAN, UNDO, REDO];
const NO_PEN = [SPACE, COPY, DELETE, PASTE, PAN, UNDO, REDO];
const WIDTHS = {
	note: [1200, 460, 400, 340, 280],
	PDF: [1200, 460, 400, 340, 280],
	board: [1200, 260, 230, 200, 170],
	presentation: [1200, 340, 300, 260, 220],
};
const HEIGHTS = {
	note: [460, 250, 210, 170, 130],
	PDF: [460, 250, 210, 170, 130],
	board: [460, 200, 150, 110, 80],
	presentation: [460, 240, 180, 140, 110],
};
const REDO_FIRST = [REDO, SPACE, COPY, PASTE, DELETE, PEN_INK_TOGGLE, PAN, UNDO];
const WITHOUT_UNDO = [SPACE, COPY, PASTE, DELETE, PEN_INK_TOGGLE, PAN, REDO];

const PX: Record<string, number> = {
	"handwriting-mobile-tool": 32,
	"handwriting-tools-grip": 24,
	"handwriting-mobile-tools-divider": 9,
};
const LAYERS = ["handwriting-board-tools", "handwriting-slides-tools"];
const elProto = Object.getPrototypeOf(FakeEl.prototype) as {
	appendNew(this: FakeEl, tag: string, opts: { cls?: string }): FakeEl;
	setCssStyles(this: FakeEl, styles: Record<string, string>): void;
};
const { appendNew: plainAppend, setCssStyles: plainStyles } = elProto;
elProto.appendNew = function (tag, opts) {
	const el = dress(plainAppend.call(this, tag, opts));
	const px = Object.entries(PX).find(([cls]) => el.classes.has(cls))?.[1] ?? 0;
	for (const side of ["offsetWidth", "offsetHeight"]) Object.defineProperty(el, side, { value: px, configurable: true });
	if (LAYERS.some((cls) => el.classes.has(cls))) resize(el, this.clientWidth, this.clientHeight);
	return el;
};
elProto.setCssStyles = function (styles) {
	plainStyles.call(this, styles);
	const px = /^(\d+)px$/.exec(styles.width ?? "")?.[1];
	if (px) this.clientWidth = Number(px);
};
Object.defineProperty(elProto, "nextElementSibling", {
	get(this: FakeEl): FakeEl | null {
		const kids = this.parentElement?.children ?? [];
		return kids[kids.indexOf(this) + 1] ?? null;
	},
});
function dress(el: FakeEl): FakeEl {
	const closest = (sel: string): FakeEl | null => {
		let at: FakeEl | null = el;
		while (at && !at.classes.has(sel.slice(1))) at = at.parentElement;
		return at;
	};
	Object.defineProperty(el, "closest", { value: closest, configurable: true });
	place(el, 0, 0, 0, 0);
	return el;
}
function place(el: FakeEl, left: number, top: number, right: number, bottom: number): void {
	el.rect = Object.assign({ left, top, width: right - left, height: bottom - top }, { right, bottom });
}
function resize(el: FakeEl, width: number, height: number): void {
	el.clientWidth = width;
	el.clientHeight = height;
}

class Page extends FakeDoc {
	readonly panes: FakeEl[] = [];
	querySelectorAll(sel: string): FakeEl[] {
		return this.panes.flatMap((p) => p.querySelectorAll(sel));
	}
	querySelector(sel: string): FakeEl | null {
		return this.querySelectorAll(sel)[0] ?? null;
	}
}
let page = new Page();

type Pointer = "mouse" | "touch" | "pen";
function tap(el: FakeEl, pointerType: Pointer = "mouse"): void {
	for (const type of ["pointerdown", "pointerup", "click"]) {
		el.ownerDocument.fire(type, { target: el, pointerType, pointerId: 3 });
		if (!el.disabled) el.fire(type, { pointerType, pointerId: 3, detail: 1 });
	}
}

interface Plugin {
	settings: { toolbarBlocks: ToolbarBlocks | null };
	pdfInk: Map<object, PdfInkController>;
	onloadDevice(): Promise<void>;
	loadSettings(): Promise<void>;
	persistSettings(): Promise<void>;
	onExternalSettingsChange(): Promise<void>;
}
let plugin: Plugin;
const file = { text: "", read: Promise.resolve(), write: Promise.resolve() };
const inFile = (): Record<string, unknown> => JSON.parse(file.text) as Record<string, unknown>;

let penDevice = true;
async function load(): Promise<void> {
	const store = new Map<string, unknown>(penDevice ? [["handwriting-device-pen-hardware-seen", "true"]] : []);
	const p = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	Object.assign(p, {
		gatedCommandDefs: new Map(),
		pdfInk: new Map(),
		loadData: async (): Promise<unknown> => {
			const text = file.text;
			await file.read;
			return text === "" ? null : (JSON.parse(text) as unknown);
		},
		saveData: async (data: unknown): Promise<void> => {
			const text = JSON.stringify(data);
			await file.write;
			file.text = text;
		},
		settingsTimer: null, settingsDirty: false, settingsWriting: null, settingsWriteAgain: false,
		store: { useInkFolder: () => {}, inkFolder: () => ".handwriting", holdWrites: () => {}, releaseWrites: () => {}, flushDispatch: () => {} },
		pdfStore: { attachHost: () => {} },
		pageIds: new PageIdIndex(),
		app: {
			loadLocalStorage: (key: string): unknown => store.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown): void => void store.set(key, value),
			workspace: { onLayoutReady: () => {}, iterateAllLeaves: () => {} },
			vault: {
				getAbstractFileByPath: () => null,
				adapter: {
					exists: async (path: string) => path === SETTINGS_FILE && file.text !== "",
					list: async () => ({ files: [], folders: [] }),
					read: async () => file.text,
				},
			},
			commands: { removeCommand: () => {} },
		},
		manifest: { version: "1.6.0", dir: ".obsidian/plugins/handwriting" },
		applyPaperTo: () => {}, applyPaper: () => {}, applyBooxMode: () => {}, refreshHeaderActions: () => {},
		applyStatusBarVisibility: () => {}, applyGatedCommandRegistration: () => {},
	});
	plugin = p as unknown as Plugin;
	await plugin.onloadDevice();
	await plugin.loadSettings();
}
async function launch(saved: Record<string, unknown> = {}): Promise<void> {
	file.text = JSON.stringify({ ...DEFAULT_SETTINGS, penTools: "show", toolbarBlocks: SAVED, ...saved });
	await load();
}
async function freshInstall(toolbarCorner: string, penTools = "show"): Promise<void> {
	file.text = "";
	await load();
	await saves();
	file.text = JSON.stringify({ ...inFile(), penTools, toolbarCorner });
	await load();
}
async function saves(): Promise<void> {
	await plugin.persistSettings();
	await plugin.persistSettings();
}

interface Open {
	kind: Kind;
	pane: FakeEl;
	inkChanged(): void;
	ended(): number;
	ears(): number;
	close(): void;
}
interface Size {
	width: number;
	height: number;
	doc?: Page;
}
const WIDE: Size = { width: 1200, height: 900 };
const openNow: Open[] = [];

function open(kind: Kind, size: Size = WIDE): Open {
	const doc = size.doc ?? page;
	const pane = dress(new FakeEl("div", doc));
	resize(pane, size.width, size.height);
	doc.panes.push(pane);
	const heard = new Set<() => void>();
	const hear = (fn: () => void): (() => void) => {
		heard.add(fn);
		return () => void heard.delete(fn);
	};
	let ended = 0;
	let close: () => void;
	if (kind === "note") {
		const info = { app: { commands: { executeCommandById: () => {} } }, file: { path: "note.md" } };
		const overlay = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
		Object.assign(overlay, {
			view: { dom: pane, contentDOM: dress(new FakeEl("div", doc)), state: { field: (f: unknown) => (f === editorInfoField ? info : undefined) } },
			container: {}, mobileTools: null, chromeHostPatched: null, selection: { isEmpty: true, strokeIds: [], imageIds: [] },
		});
		const note = overlay as unknown as InkOverlayPlugin;
		instances.add(note);
		note.ensurePenTools();
		close = () => {
			instances.delete(note);
			note.mobileTools?.destroy();
			note.noteZoomControls?.destroy();
		};
	} else if (kind === "PDF") {
		const win = {
			devicePixelRatio: 1, setTimeout: () => 0, clearTimeout: () => {}, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
			addEventListener: () => {}, removeEventListener: () => {},
			getComputedStyle: () => ({ position: "relative" }), navigator: { maxTouchPoints: 0, userAgent: "test" },
		};
		const pdf = new PdfInkController(pane as unknown as HTMLElement, win as unknown as Window, () => [], () => "doc-1", () => []);
		pdf.mount();
		plugin.pdfInk.set(pane, pdf);
		close = () => {
			plugin.pdfInk.delete(pane);
			pdf.unmount();
		};
	} else if (kind === "board") {
		const target: BoardToolsTarget = {
			live: () => true, undo: () => {}, redo: () => {}, canUndo: () => true, canRedo: () => true,
			endStroke: () => void ended++,
			watch: hear,
		};
		close = mountBoardTools(pane as unknown as HTMLElement, target, () => {}, () => {});
	} else {
		const actions: SlidesActions = {
			ownerDocument: doc as unknown as Document,
			status: () => ({ revision: 0, pendingGesture: false, live: true, mutable: true, index: 0, currentCount: 1, totalCount: 1, undoLabel: null, redoLabel: null }),
			run: () => true,
			finishGesture: () => void ended++,
			onChange: hear,
		};
		close = mountSlidesTools(pane as unknown as HTMLElement, actions, {} as never, () => {}, () => {});
	}
	const made: Open = {
		kind, pane,
		close: () => {
			doc.panes.splice(doc.panes.indexOf(pane), 1);
			close();
		},
		inkChanged: () => [...heard].forEach((fn) => fn()),
		ended: () => ended,
		ears: () => heard.size,
	};
	openNow.push(made);
	return made;
}
function shut(s: Open): void {
	openNow.splice(openNow.indexOf(s), 1);
	s.close();
}

const nameOf = (el: FakeEl): string => {
	const label = el.dataset.tipLabel ?? "";
	if (label === "Clear ink on this slide") return CLEAR;
	if (label === "Clear all presentation ink") return CLEAR_ALL;
	const [name] = /^(Pen|Highlighter)(?=: )/.exec(label) ?? [label];
	return BUTTONS.find((b) => b.label === name)?.commandId ?? `no button is called ${label}`;
};
const tools = (el: FakeEl): string[] =>
	el.children
		.filter((k) => k.classes.has("handwriting-mobile-tool") && !k.classes.has("handwriting-tools-collapse") && !k.classes.has("handwriting-tools-more"))
		.map(nameOf);
function toolbarOf(s: Open): FakeEl {
	const bars = s.pane.querySelectorAll(".handwriting-mobile-tools");
	expect(bars.length, `toolbars on the ${s.kind}`).toBe(1);
	expect(s.pane.querySelectorAll(".handwriting-pen-pill").length, `pills on the ${s.kind}`).toBe(1);
	return bars[0]!;
}
const part = (s: Open, cls: string): FakeEl => s.pane.querySelector(`.${cls}`)!;
function shown(s: Open): { row: string[]; more: string[]; at: string[] } {
	const at = [...toolbarOf(s).classes].filter((c) => c !== "handwriting-mobile-tools").sort();
	return { row: tools(part(s, "handwriting-mobile-tools-face")), more: tools(part(s, "handwriting-mobile-tools-more")), at };
}
const row = (s: Open): string[] => shown(s).row;
function opened(kind: Kind, size: Size = WIDE): ReturnType<typeof shown> {
	const s = open(kind, size);
	const seen = shown(s);
	shut(s);
	return seen;
}

interface Box {
	drawn(): { row: string[]; behind: string[]; off: string[] };
	resetIsGrey(): boolean;
	reset(how?: Pointer): void;
	drag(id: string, to: "front" | "off", how?: Pointer): void;
	hold(id: string, to: "front" | "off", how?: Pointer): { drop(): void; cancel(): void };
	look(): string;
	block(id: string): FakeEl;
	close(): void;
}
const boxes: Box[] = [];

function openBox(): Box {
	const tab = Object.create(HandwritingSettingTab.prototype) as unknown as Record<string, unknown> & { renderFoldOrder(setting: unknown): void; hide(): void };
	Object.assign(tab, { plugin, foldOrder: null });
	const settingEl = dress(new FakeEl("div", page));
	tab.renderFoldOrder({ settingEl, controlEl: dress(new FakeEl("div", page)) });
	const zone = (name: string): FakeEl => settingEl.querySelectorAll(".handwriting-blocks-zone").find((z) => z.classes.has(`is-${name}`))!;
	const ids = (name: string): string[] => zone(name).querySelectorAll(".handwriting-blocks-block").map((b) => b.dataset.commandId ?? "");
	const button = (): FakeEl => settingEl.querySelector(".handwriting-blocks-reset")!;
	const block = (id: string): FakeEl => settingEl.querySelectorAll(".handwriting-blocks-block").find((b) => b.dataset.commandId === id)!;
	const text = (el: FakeEl): string => `${[...el.classes].join(".")} ${el.dataset.commandId ?? ""} ${el.style.left ?? ""} ${el.style.top ?? ""}\n${el.children.map(text).join("")}`;
	const box: Box = {
		look: () => text(settingEl.querySelector(".handwriting-blocks-card")!),
		block,
		drawn: () => ({ row: ids("row"), behind: ids("behind"), off: ids("tray") }),
		resetIsGrey: () => button().disabled,
		reset: (how) => {
			expect(button().disabled, "premise: Reset can be pressed").toBe(false);
			tap(button(), how);
		},
		drag: (id, to, how) => box.hold(id, to, how).drop(),
		hold: (id, to, how = "mouse") => {
			for (const [name, top] of [["row", 0], ["tray", 200]] as const) {
				const blocks = zone(name).querySelectorAll(".handwriting-blocks-block");
				place(zone(name), 0, top, blocks.length * 40 + 40, top + 36);
				blocks.forEach((b, i) => place(b, i * 40, top, i * 40 + 36, top + 36));
			}
			const el = block(id);
			const [x, y] = [el.rect.left + 5, el.rect.top + 5];
			const at = { pointerId: 7, pointerType: how, button: 0, clientX: x, clientY: y };
			const end = { ...at, clientX: 2, clientY: to === "front" ? 18 : 218 };
			page.fire("pointerdown", { ...at, target: el });
			el.fire("pointerdown", at);
			page.fire("pointermove", { ...end, target: el });
			return {
				drop: () => page.fire("pointerup", { ...end, target: el }),
				cancel: () => page.fire("pointercancel", { ...end, target: el }),
			};
		},
		close: () => {
			boxes.splice(boxes.indexOf(box), 1);
			tab.hide();
		},
	};
	boxes.push(box);
	return box;
}

const desktop = { ...Platform };
let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
	errors = vi.spyOn(console, "error");
	resetPenToolsForTest();
	page = new Page();
	g.document = page;
	file.read = file.write = Promise.resolve();
	penDevice = true;
});
afterEach(async () => {
	const said = errors.mock.calls.map((c: unknown[]) => c.map(String).join(" "));
	errors.mockRestore();
	for (const b of [...boxes]) b.close();
	for (const s of openNow.splice(0)) s.close();
	const left = liveStrips.size;
	for (const strip of [...liveStrips]) strip.destroy();
	await saves();
	onStripFoldOrderChange(null);
	setStripFoldOrder(DEFAULT_FOLD_ORDER);
	setToolbarBlocks(null);
	Object.assign(Platform, desktop);
	expect(left, "toolbars still held after every surface closed").toBe(0);
	expect(said, "an error was swallowed").toEqual([]);
});

describe.each(KINDS)("the toolbar on an open %s follows the options box", (kind) => {
	const as = PLACED[kind];

	it.each([
		["a row at the bottom, by mouse", "bottom-left", "mouse", {}],
		["a row at the bottom, by pen", "bottom-left", "pen", {}],
		["a row at the bottom, by finger on a tablet", "bottom-left", "touch", { isMobileApp: true, isMobile: true, isTablet: true, isDesktopApp: false }],
		["a column on the left edge, by mouse", "left-edge", "mouse", {}],
		["a column on the left edge, by finger on a touch screen", "left-edge", "touch", {}],
		["a column on the right edge, by finger on a tablet", "right-edge", "touch", { isMobileApp: true, isMobile: true, isTablet: true, isDesktopApp: false }],
	] as const)("%s: Reset, a drag to the front and a drag off show at once, and stay when the box closes", async (_name, toolbarCorner, how, device) => {
		Object.assign(Platform, device);
		await launch({ toolbarCorner });
		const s = open(kind);
		const at = shown(s).at;
		expect(at.includes("is-column"), "premise: a column on an edge").toBe(toolbarCorner !== "bottom-left");
		expect(row(s), "premise: the saved arrangement stands").toEqual(as(AS_SAVED));
		const box = openBox();
		box.reset(how);
		expect.soft(row(s), "Reset").toEqual(as(BY_DEFAULT));
		box.drag(REDO, "front", how);
		expect.soft(row(s), "Redo dragged to the front").toEqual(as(REDO_FIRST));
		box.reset(how);
		expect.soft(row(s), "Reset again").toEqual(as(BY_DEFAULT));
		box.drag(UNDO, "off", how);
		expect.soft(row(s), "Undo dragged off").toEqual(as(WITHOUT_UNDO));
		box.reset(how);
		box.close();
		expect(shown(s), "Reset, and the box closed").toEqual({ row: as(BY_DEFAULT), more: [], at });
	});

	it("narrow, with More open: the row, and what waits behind More, are the default's", async () => {
		await launch();
		const phone: Size = { width: kind === "note" || kind === "PDF" ? 360 : 230, height: 700 };
		const s = open(kind, phone);
		const before = shown(s);
		if (kind === "note" || kind === "PDF") {
			expect(before.more.length, "premise: some wait behind More").toBeGreaterThan(0);
			tap(part(s, "handwriting-tools-more"), "touch");
			expect(shown(s).at, "premise: More is open").toContain("is-more-open");
		}
		const box = openBox();
		box.reset("touch");
		const reset = shown(s);
		expect.soft(reset, "Reset").toEqual(opened(kind, phone));
		expect.soft([...reset.row, ...reset.more].sort(), "Reset, every button there").toEqual(as(BY_DEFAULT).sort());
		box.drag(UNDO, reset.row.includes(LASSO) ? "front" : "off", "touch");
		expect(shown(s), "Undo dragged").toEqual(opened(kind, phone));
		expect(shown(s)).not.toEqual(reset);
	});

	it.each([
		["five widths of a row", "bottom-left"],
		["five heights of a column on the left edge", "left-edge"],
		["five heights of a column on the right edge", "right-edge"],
	])("a fold order and an arrangement changed in an older version, at %s: Reset gives the toolbar of a fresh install, also after a reload", async (_name, toolbarCorner) => {
		const sizes: Size[] = toolbarCorner === "bottom-left" ? WIDTHS[kind].map((width) => ({ width, height: 900 })) : HEIGHTS[kind].map((height) => ({ width: 900, height }));
		await freshInstall(toolbarCorner);
		const fresh = sizes.map((size) => opened(kind, size));
		await launch({ stripFoldOrder: OLD_FOLDS, toolbarCorner });
		const panes = sizes.map((size) => open(kind, size));
		if (kind === "note" || kind === "PDF") {
			expect(fresh.map((s) => s.more.length > 0), "premise: where buttons wait behind More").toEqual([false, true, true, true, true]);
			expect(panes.filter((s, i) => shown(s).more.join() === fresh[i]!.more.join()).length, "premise: the older order put others there").toBeLessThan(5);
		}
		const box = openBox();
		box.reset();
		expect.soft(panes.map(shown), "Reset").toEqual(fresh);
		expect.soft(box.resetIsGrey(), "Reset greys").toBe(true);
		box.close();
		for (const s of panes) shut(s);
		await saves();
		await load();
		expect(sizes.map((size) => opened(kind, size)), "after a reload").toEqual(fresh);
	});

	it("a column on the right edge, the pen toolbar on auto: Reset shows with the box open, once it is closed, and with More opened", async () => {
		const sizes: Size[] = [WIDE, { width: 900, height: HEIGHTS[kind][2]! }];
		markPenSeen();
		await freshInstall("right-edge", "auto");
		const fresh = sizes.map((size) => opened(kind, size));
		await launch({ toolbarCorner: "right-edge", penTools: "auto" });
		const panes = sizes.map((size) => open(kind, size));
		expect(panes.map((s) => shown(s).at.includes("is-column")), "premise: columns").toEqual([true, true]);
		expect(panes.map(shown), "premise: not the default yet").not.toEqual(fresh);
		const box = openBox();
		box.reset();
		expect.soft(panes.map(shown), "the box open").toEqual(fresh);
		box.close();
		expect.soft(panes.map(shown), "the box closed").toEqual(fresh);
		await saves();
		expect([inFile().toolbarBlocks, inFile().stripFoldOrder], "the file").toEqual([null, DEFAULT_FOLD_ORDER]);
		if (kind !== "note" && kind !== "PDF") return;
		tap(part(panes[1]!, "handwriting-tools-more"), "pen");
		const { row: onRow, more, at } = shown(panes[1]!);
		expect(at, "More opened").toContain("is-more-open");
		expect(more.length, "premise: buttons wait behind More").toBeGreaterThan(0);
		expect({ onRow, more }).toEqual({ onRow: fresh[1]!.row, more: fresh[1]!.more });
	});

	it("in two panes, a popped-out window and a background tab at once: every one follows", async () => {
		await launch();
		const panes = [open(kind), open(kind, { width: 900, height: 700 }), open(kind, { ...WIDE, doc: new Page() })];
		const tab = open(kind, { width: 0, height: 0 });
		const box = openBox();
		box.reset();
		expect.soft(panes.map(row), "Reset").toEqual(panes.map(() => as(BY_DEFAULT)));
		box.drag(REDO, "front");
		expect.soft(panes.map(row), "Redo dragged to the front").toEqual(panes.map(() => as(REDO_FIRST)));
		for (const el of [tab.pane, ...tab.pane.querySelectorAll(LAYERS.map((c) => `.${c}`).join(", "))]) resize(el, WIDE.width, WIDE.height);
		for (const strip of liveStrips) strip.layoutOverflow();
		expect(row(tab), "the background tab, brought to the front").toEqual(as(REDO_FIRST));
	});

	it("collapsed to its pill: it stays a pill, and opens with the default buttons", async () => {
		await launch();
		const s = open(kind);
		tap(part(s, "handwriting-tools-collapse"));
		expect(shown(s).at, "premise: collapsed").toContain("is-collapsed");
		openBox().reset();
		const still = shown(s).at.includes("is-collapsed") && part(s, "handwriting-pen-pill").classes.has("is-showing");
		tap(part(s, "handwriting-pen-pill"));
		expect(still, "still a pill after Reset").toBe(true);
		expect(shown(s).at, "opened").not.toContain("is-collapsed");
		expect(row(s)).toEqual(as(BY_DEFAULT));
	});

	it.each([
		["never set", {}],
		["never set, over a fold order an older version saved", { stripFoldOrder: OLD_FOLDS }],
	])("the arrangement %s: a drag, then Reset", async (_name, saved) => {
		await launch({ toolbarBlocks: null, ...saved });
		expect(plugin.settings.toolbarBlocks, "premise: unset").toBeNull();
		const s = open(kind);
		const box = openBox();
		box.drag(UNDO, "off");
		expect.soft(row(s), "Undo dragged off").toEqual(opened(kind).row);
		expect.soft(row(s), "Undo dragged off").not.toContain(UNDO);
		box.reset();
		expect(row(s), "Reset").toEqual(as(BY_DEFAULT));
	});

	it("another device's arrangement, read from the file, shows; Reset after it shows and is saved", async () => {
		await launch();
		const s = open(kind);
		file.text = JSON.stringify({ ...inFile(), toolbarBlocks: OTHER });
		await plugin.onExternalSettingsChange();
		expect.soft(row(s), "the other device's").toEqual(as([REDO, SPACE, UNDO, PAN]));
		openBox().reset();
		await saves();
		expect(row(s), "Reset").toEqual(as(BY_DEFAULT));
		expect(inFile().toolbarBlocks, "the file").toBeNull();
	});

	it.each([
		["read", "arranged before", {}],
		["write", "arranged before", {}],
		["read", "never arranged", { toolbarBlocks: null }],
		["write", "never arranged", { toolbarBlocks: null }],
	] as const)("Reset pressed while a drag's own save waits on its %s, the toolbar %s: it holds, on screen and in the file", async (step, _name, saved) => {
		await launch(saved);
		const s = open(kind);
		const box = openBox();
		let go = (): void => {};
		file[step] = new Promise<void>((done) => (go = done));
		box.drag(COPY, "off");
		for (let i = 0; i < 20; i++) await Promise.resolve();
		box.reset();
		file[step] = Promise.resolve();
		go();
		await saves();
		expect(inFile().toolbarBlocks, "in the file").toBeNull();
		expect(row(s), "on screen").toEqual(as(BY_DEFAULT));
	});

	it("after a reload the toolbar is still the default", async () => {
		await launch();
		const s = open(kind);
		const box = openBox();
		box.reset();
		await saves();
		box.close();
		shut(s);
		await load();
		expect(plugin.settings.toolbarBlocks, "read back from the file").toBeNull();
		expect(row(open(kind))).toEqual(as(BY_DEFAULT));
	});

	it("ten changes leave one toolbar, no listener behind, the tool in hand, and a live stroke alone", async () => {
		await launch({ toolbarBlocks: null });
		const s = open(kind);
		const box = openBox();
		const counts = (): Record<string, number> => ({
			toolbars: liveStrips.size,
			toolbarListeners: penToolsListenerCountForTest(),
			strokeEnds: endStrokeSurfaces.size,
			cursorHides: hideCursorSurfaces.size,
			ears: s.ears(),
			document: page.documentListenerCount(),
			pane: s.pane.children.length,
		});
		const before = counts();
		const tool = getInlineTool();
		for (let i = 0; i < 5; i++) {
			box.drag(REDO, "front");
			box.reset();
		}
		expect(counts()).toEqual(before);
		expect(row(s)).toEqual(as(BY_DEFAULT));
		expect(getInlineTool(), "the tool in hand").toBe(tool);
		expect(s.ended(), "live strokes ended").toBe(0);
	});

	it("a tool's popup open and a stroke under way: the buttons follow at once, the popup closes, the stroke goes on", async () => {
		await launch();
		const s = open(kind);
		const strip = (): MobileTools => [...liveStrips].find((t) => (t.el as unknown as FakeEl) === toolbarOf(s))!;
		tap(part(s, "handwriting-mobile-tools-face").children.find((b) => b.classes.has("handwriting-mobile-tool") && nameOf(b) === PEN)!, "pen");
		expect(strip().openNibSlider, "premise: the pen's popup is open").toBe("pen");
		const [tool, before, everywhere] = [getInlineTool(), s.ended(), vi.fn()];
		endStrokeSurfaces.add(everywhere);
		file.text = JSON.stringify({ ...inFile(), toolbarBlocks: OTHER });
		await plugin.onExternalSettingsChange();
		endStrokeSurfaces.delete(everywhere);
		expect(row(s)).toEqual(as([REDO, SPACE, UNDO, PAN]));
		expect(strip().openNibSlider, "the popup").toBeNull();
		expect([s.ended() - before, everywhere.mock.calls.length], "strokes ended").toEqual([0, 0]);
		expect(getInlineTool(), "the tool in hand").toBe(tool);
	});

	it("nothing changed: a stroke, a save, and the toolbar setting set again keep the toolbar that stands", async () => {
		await launch();
		markPenSeen();
		const s = open(kind);
		const first = toolbarOf(s);
		s.inkChanged();
		expect(toolbarOf(s) === first, "the same toolbar after a stroke").toBe(true);
		openBox().reset();
		const after = toolbarOf(s);
		expect(after === first, "Reset builds it again").toBe(false);
		s.inkChanged();
		setPenToolsMode("auto");
		setPenToolsMode("show");
		await saves();
		expect(toolbarOf(s) === after, "the same toolbar still stands").toBe(true);
	});
});

const DEVICES: Array<[string, boolean, string[], string[]]> = [
	["a device that has held a pen", true, BY_DEFAULT, ["handwriting:pen-only-toggle", "handwriting:insert-block"]],
	["a device that never held one", false, NO_PEN, ["handwriting:insert-block"]],
];

describe.each(KINDS)("nothing arranged, on an open %s", (kind) => {
	const as = PLACED[kind];

	it.each(DEVICES)("%s: a button dragged off, then Reset: the toolbar and the box are as they were before, also after a reload", async (_name, pen, first) => {
		penDevice = pen;
		await launch({ toolbarBlocks: null });
		const s = open(kind);
		const box = openBox();
		const before = { toolbar: shown(s), box: box.drawn() };
		expect([before.toolbar.row, before.box.row], "premise: 1.5.5's order").toEqual([as(first), first]);
		expect.soft(box.resetIsGrey(), "nothing to reset before the first move").toBe(true);
		box.drag(UNDO, "off");
		expect(row(s), "Undo dragged off").toEqual(as(first.filter((id) => id !== UNDO)));
		expect(box.resetIsGrey(), "Reset can be pressed").toBe(false);
		box.reset();
		expect({ toolbar: shown(s), box: box.drawn() }, "Reset").toEqual(before);
		expect(box.resetIsGrey(), "Reset greys").toBe(true);
		box.close();
		shut(s);
		await saves();
		await load();
		expect({ toolbar: opened(kind), box: openBox().drawn() }, "after a reload").toEqual(before);
	});

	it.each(DEVICES)("%s: a first install starts on that same toolbar, with nothing to reset", async (_name, pen, first) => {
		penDevice = pen;
		await freshInstall("bottom-left");
		expect(row(open(kind)), "the toolbar").toEqual(as(first));
		const box = openBox();
		expect(box.drawn().row, "the box").toEqual(first);
		expect(box.resetIsGrey(), "Reset is grey").toBe(true);
	});
});

describe("the options box itself", () => {
	const OFF_BY_DEFAULT = DEVICES[0]![3];

	it.each(DEVICES)("%s: Pen only stands off the toolbar where a pen was used and is not offered elsewhere, Insert handwriting block stands off it, before any move and after Reset", async (_name, pen, _first, off) => {
		penDevice = pen;
		await launch({ toolbarBlocks: null });
		const box = openBox();
		expect(box.drawn().off, "before any move").toEqual(off);
		box.drag("handwriting:insert-block", "front");
		expect(box.drawn().off, "Insert handwriting block dragged on").toEqual(off.slice(0, -1));
		box.reset();
		expect(box.drawn().off, "Reset").toEqual(off);
	});

	it("one settings file on two devices: Reset pressed on the one with no pen gives each its own toolbar back", async () => {
		penDevice = false;
		await launch();
		const there = openBox();
		there.reset();
		expect(opened("note").row, "where it was pressed").toEqual(PLACED.note(NO_PEN));
		there.close();
		await saves();
		penDevice = true;
		await load();
		expect(opened("note").row, "the device with a pen").toEqual(PLACED.note(BY_DEFAULT));
		expect(openBox().resetIsGrey(), "nothing to reset there").toBe(true);
	});

	it("an arrangement that puts the buttons where they stand with nothing arranged: Reset is grey on that kind of device, and can be pressed on the other", async () => {
		penDevice = false;
		await launch({ toolbarBlocks: { middle: NO_PEN.slice(0, -2), end: NO_PEN.slice(-2) } });
		const same = openBox();
		expect(same.resetIsGrey(), "no pen").toBe(true);
		same.drag(SPACE, "off");
		expect(same.resetIsGrey(), "a button dragged off").toBe(false);
		same.drag(SPACE, "front");
		expect(same.resetIsGrey(), "and put back by hand").toBe(true);
		same.close();
		await saves();
		penDevice = true;
		await load();
		const other = openBox();
		expect(other.drawn().row, "premise: the arrangement stands").toEqual(NO_PEN);
		expect(other.resetIsGrey(), "a pen").toBe(false);
	});

	it.each(["bottom-left", "left-edge", "right-edge"])("the toolbar drawn in it (%s): Reset draws the default and greys, and so does the box opened again, and after a reload", async (toolbarCorner) => {
		await launch({ toolbarCorner });
		open("note");
		const ears = penToolsListenerCountForTest();
		const box = openBox();
		expect(box.drawn().row, "premise: the saved arrangement is drawn").toEqual(AS_SAVED);
		box.reset();
		const byDefault = { row: BY_DEFAULT, behind: [], off: OFF_BY_DEFAULT };
		expect(box.drawn(), "Reset").toEqual(byDefault);
		expect(box.resetIsGrey(), "Reset greys").toBe(true);
		box.drag(REDO, "front");
		expect(box.drawn().row, "Redo dragged to the front").toEqual(REDO_FIRST);
		expect(box.resetIsGrey(), "Reset can be pressed again").toBe(false);
		box.reset();
		box.close();
		const again = openBox();
		expect(again.drawn(), "opened again").toEqual(byDefault);
		expect(again.resetIsGrey(), "opened again").toBe(true);
		again.close();
		expect(penToolsListenerCountForTest(), "listeners once the box is closed").toBe(ears);
		await saves();
		for (const s of openNow.splice(0)) s.close();
		await load();
		const reloaded = openBox();
		expect(reloaded.drawn(), "after a reload").toEqual(byDefault);
		expect(reloaded.resetIsGrey(), "after a reload").toBe(true);
	});

	it("over a narrow note: what the box draws behind More is what the note's toolbar puts there, before and after Reset", async () => {
		await launch();
		const s = open("note", { width: 360, height: 700 });
		const box = openBox();
		const same = (): void => {
			const { row: onRow, behind } = box.drawn();
			expect({ row: onRow, more: behind }).toEqual({ row: row(s).slice(4), more: shown(s).more });
		};
		expect(box.drawn().behind.length, "premise: some wait behind More").toBeGreaterThan(0);
		same();
		box.reset("touch");
		same();
		expect(box.resetIsGrey()).toBe(true);
	});

	it("nothing arranged over a fold order of an older version: Reset can be pressed, and then it greys with both at the default", async () => {
		await launch({ toolbarBlocks: null, stripFoldOrder: OLD_FOLDS });
		const s = open("note", { width: 360, height: 700 });
		const box = openBox();
		expect(box.resetIsGrey(), "before").toBe(false);
		box.reset();
		expect.soft(box.resetIsGrey(), "after").toBe(true);
		expect.soft(shown(s), "the toolbar").toEqual(opened("note", { width: 360, height: 700 }));
		expect.soft(box.drawn().behind, "the box").toEqual(shown(s).more);
		await saves();
		expect([inFile().toolbarBlocks, inFile().stripFoldOrder], "the file").toEqual([null, DEFAULT_FOLD_ORDER]);
	});

	it.each([
		["a second device's file, with an arrangement of its own", { toolbarBlocks: OTHER }],
		["an older file, with the arrangement Reset had just replaced", { toolbarBlocks: SAVED }],
		["an older version's file, with no arrangement and a fold order of its own", { toolbarBlocks: undefined, stripFoldOrder: OLD_FOLDS }],
	])("Reset, then %s is read in: the box and the toolbar still agree, and Reset works again", async (_name, theirs) => {
		await launch();
		const s = open("note");
		const box = openBox();
		box.reset();
		await saves();
		file.text = JSON.stringify({ ...inFile(), ...theirs });
		await plugin.onExternalSettingsChange();
		expect(row(s), "the toolbar shows the file's").toEqual(opened("note").row);
		expect(row(s), "premise: not the default").not.toEqual(PLACED.note(BY_DEFAULT));
		expect.soft(box.drawn().row, "the box draws the toolbar as it is").toEqual(row(s).slice(4));
		expect(box.resetIsGrey(), "Reset can be pressed").toBe(false);
		box.reset();
		expect(row(s), "Reset again").toEqual(PLACED.note(BY_DEFAULT));
		expect(box.drawn().row, "Reset again").toEqual(BY_DEFAULT);
		expect(box.resetIsGrey(), "Reset greys").toBe(true);
		await saves();
		expect(inFile().toolbarBlocks, "the file").toBeNull();
	});

	it("Reset, then an older version's file with no arrangement and the default fold order is read in: the toolbar stays, and there is nothing to reset", async () => {
		await launch();
		const s = open("note");
		const box = openBox();
		box.reset();
		await saves();
		file.text = JSON.stringify({ ...inFile(), toolbarBlocks: undefined });
		await plugin.onExternalSettingsChange();
		expect(row(s), "the toolbar").toEqual(PLACED.note(BY_DEFAULT));
		expect(box.drawn().row, "the box").toEqual(BY_DEFAULT);
		expect(box.resetIsGrey(), "Reset is grey").toBe(true);
	});

	it.each([
		["dropped", "drop", [REDO, COPY, SPACE, UNDO, PAN]],
		["given up", "cancel", [REDO, SPACE, UNDO, PAN]],
	] as const)("a file read in during a drag: the drag goes on as it was, and once the button is %s the box shows the toolbar again", async (_name, end, after) => {
		await launch();
		const s = open("note");
		const box = openBox();
		box.reset();
		await saves();
		const held = box.hold(COPY, "front", "touch");
		const look = box.look();
		expect(look, "premise: a drag is under way").toContain("is-dragging");
		file.text = JSON.stringify({ ...inFile(), toolbarBlocks: OTHER });
		await plugin.onExternalSettingsChange();
		expect(row(s), "the toolbar shows the file's").toEqual(PLACED.note([REDO, SPACE, UNDO, PAN]));
		expect(box.look(), "nothing in the box moved under the finger").toBe(look);
		held[end]();
		expect.soft(row(s), "the toolbar").toEqual(PLACED.note([...after]));
		expect.soft(box.drawn().row, "the box").toEqual(after);
		expect(box.resetIsGrey(), "Reset can be pressed").toBe(false);
		await saves();
		const saved = inFile().toolbarBlocks as ToolbarBlocks;
		expect([...saved.middle, ...saved.end], "the file").toEqual(after);
	});

	it("the same arrangement read in, with another setting changed: nothing is drawn again and the focus stays", async () => {
		await launch();
		open("note");
		const box = openBox();
		const at = box.block(COPY);
		at.tabIndex = 0;
		at.focus();
		expect(page.activeElement === at, "premise: a button of the box has the focus").toBe(true);
		const [look, strips] = [box.look(), [...liveStrips]];
		const moves = vi.spyOn(FakeEl.prototype, "insertBefore");
		file.text = JSON.stringify({ ...inFile(), eraserRadiusPx: 21 });
		await plugin.onExternalSettingsChange();
		const moved = moves.mock.calls.length;
		moves.mockRestore();
		expect(moved, "elements moved").toBe(0);
		expect(box.look()).toBe(look);
		expect([...liveStrips].every((strip, i) => strip === strips[i]) && liveStrips.size === strips.length, "the same toolbars").toBe(true);
		expect(page.activeElement === at, "the focus").toBe(true);
	});

	it("Reset, while a second device's file with the old arrangement lands under its save: Reset holds", async () => {
		await launch();
		const s = open("note");
		const box = openBox();
		box.reset();
		file.text = JSON.stringify({ ...inFile(), toolbarBlocks: SAVED, eraserRadiusPx: 21 });
		await plugin.onExternalSettingsChange();
		await saves();
		expect(row(s)).toEqual(PLACED.note(BY_DEFAULT));
		expect(inFile().toolbarBlocks).toBeNull();
		expect(inFile().eraserRadiusPx, "and the other device's own change is kept").toBe(21);
	});
});
