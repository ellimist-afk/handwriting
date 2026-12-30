import { mountBoardTools } from "../../src/board/BoardTools";
import { getInkColorHex } from "../../src/ink/InkColor";
import { addStripSurface, applyToolbarPlacement, getInlineTool, getToolbarCorner, setInlineTool } from "../../src/inline/InkOverlay";
import { MobileTools, type MobileToolsHost } from "../../src/inline/MobileTools";
import { markPenHardwareSeen, setPenToolsMode } from "../../src/inline/PenToolsMode";
import { TOOLBAR_COLUMNS, TOOLBAR_CORNERS, type ToolbarCorner } from "../../src/inline/ToolbarCorner";
import { PdfInkController } from "../../src/pdf/PdfInkController";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { frames, installHostDom } from "./penMarks";

export interface Rect {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export interface PanelBuild {
	corner: string;
	width: number;
	height: number;
	collapsed: boolean;
	mobile?: boolean;
	rtl?: boolean;
}

export interface PanelProbe {
	pane: Rect;
	box: Rect;
	reach: number;
	middle: string;
	blocked: string[];
	controls: number;
	saved: string;
}

export interface PanelFrame {
	left: number;
	right: number;
	reach: number;
	under: boolean;
}

type Tools = {
	setCollapsed(on: boolean): void;
	openInkSlider: string | null;
	refreshNow(): void;
	penSlider: { pop: HTMLElement };
	hlSlider: { pop: HTMLElement };
	buttons: { el: HTMLElement; spec: { commandId: string } }[];
};

const NIB = { highlighter: "handwriting:inline-tool-highlighter", pen: "handwriting:inline-tool-pen" } as const;

let tab: HTMLElement;
let leaf: HTMLElement;
let content: HTMLElement;
let controller: PdfInkController;
let mobile = false;
let boxReads = 0;
let caughtInFlight = false;
let pointer = 0;
let ink: InkStroke[] = [];

const strip = (): HTMLElement => leaf.querySelector<HTMLElement>(".handwriting-mobile-tools")!;
const pill = (): HTMLElement => leaf.querySelector<HTMLElement>(".handwriting-pen-pill")!;
const shown = (): HTMLElement => (strip().classList.contains("is-collapsed") ? pill() : strip());
const tools = (): Tools => controller.tools as unknown as Tools;
const viewer = (): HTMLElement => leaf.querySelector<HTMLElement>(".pdf-content-container")!;
const panel = (): HTMLElement | null => leaf.querySelector<HTMLElement>(".pdf-sidebar-container");

const rect = (el: Element): Rect => {
	const r = Element.prototype.getBoundingClientRect.call(el);
	return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
};

const reachNow = (): number => {
	const p = panel();
	if (!p || getComputedStyle(p).visibility === "hidden") return 0;
	return Math.max(0, rect(p).right - rect(leaf).left);
};

function icons(parent: HTMLElement, group: string, cls: string, count: number): void {
	const box = parent.createDiv({ cls: group });
	for (let i = 0; i < count; i++) {
		box.createDiv({ cls: `clickable-icon ${cls}` }).createSpan().style.cssText = "display:block;width:16px;height:16px";
	}
}

async function build(opts: PanelBuild): Promise<void> {
	installHostDom();
	mobile = opts.mobile === true;
	document.body.className = mobile ? "is-mobile" : "";
	document.documentElement.dir = opts.rtl ? "rtl" : "ltr";
	tab = document.body.createDiv({ cls: "workspace-leaf" });
	leaf = tab.createDiv({ cls: "workspace-leaf-content" });
	leaf.dataset.type = "pdf";
	leaf.style.cssText = `width:${opts.width}px;height:${opts.height}px`;
	const head = leaf.createDiv({ cls: "view-header" });
	icons(head, "view-header-left", "nav-back", 2);
	const title = head.createDiv({ cls: "view-header-title-container" });
	title.createDiv({ cls: "view-header-title-parent", text: "Papers / Reading /" });
	title.createDiv({ cls: "view-header-title", text: "Paper" });
	icons(head, "view-actions", "view-action", 3);
	content = leaf.createDiv({ cls: "view-content" });
	setPenToolsMode("show");
	applyToolbarPlacement(opts.corner as ToolbarCorner);
	ink = [];
	const touch = (): void => {};
	const exec = (id: string): void => {
		if (id === NIB.highlighter) setInlineTool("highlighter");
		if (id === NIB.pen) setInlineTool("pen");
	};
	controller = new PdfInkController(
		leaf, window, (n) => ink.filter((s) => (s as { page?: number }).page === n), () => "page-panel", () => ink, touch, exec, touch, touch
	);
	controller.mount();
	addStripSurface(() => controller.refreshStrip());
	tools().setCollapsed(opts.collapsed);
	await frames(4);
}

const ANSWERS: Record<string, unknown> = {
	activeTool: "pen", toolColor: "#000000", eraserRadiusPx: 10, inkSizeMult: 1, paletteFor: [], presetsFor: [], penInksHere: true,
};
const noteHost = new Proxy({}, {
	get: (_none, key) => key === "setPlacement" ? applyToolbarPlacement : key === "noteViewport" ? undefined : () => ANSWERS[key as string] ?? false,
}) as unknown as MobileToolsHost;

async function other(kind: "note" | "board", corner: string, collapsed: boolean): Promise<void> {
	installHostDom();
	setPenToolsMode("show");
	applyToolbarPlacement(corner as ToolbarCorner);
	leaf = document.body.createDiv({ cls: "workspace-leaf-content" });
	leaf.style.cssText = "width:1000px;height:900px";
	icons(leaf.createDiv({ cls: "view-header" }), "view-actions", "view-action", 3);
	content = leaf.createDiv({ cls: "view-content" });
	const box = content.createDiv({ cls: kind === "note" ? "markdown-source-view" : "canvas-wrapper" });
	box.style.cssText = "position:relative;width:100%;height:100%";
	if (kind === "note") {
		const note = new MobileTools(box, noteHost);
		note.setCorner(corner as ToolbarCorner);
		note.setCollapsed(collapsed);
		addStripSurface(() => note.setCorner(getToolbarCorner()));
	} else {
		box.createDiv({ cls: "canvas-controls" }).style.cssText = "position:absolute;right:8px;top:8px;width:36px;height:210px";
		box.createDiv({ cls: "canvas-card-menu" }).style.cssText = "position:absolute;left:50%;bottom:8px;width:160px;height:44px;transform:translateX(-50%)";
		const none = (): void => {};
		mountBoardTools(box, { live: () => true, undo: none, redo: none, canUndo: () => true, canRedo: () => true, endStroke: none }, none, none);
	}
	await frames(4);
}

function load(open: "shut" | "open", pages = 4): void {
	content.empty();
	const bar = content.createDiv({ cls: "pdf-toolbar" });
	for (const side of ["left", "right"]) icons(bar, `pdf-toolbar-${side}`, "pdf-toolbar-button", 2);
	const outer = document.createElement("div");
	outer.className = "pdf-container";
	const box = outer.createDiv({ cls: "pdf-content-container" });
	const scroll = box.createDiv({ cls: "pdf-viewer-container" });
	const doc = scroll.createDiv({ cls: "pdfViewer" });
	doc.style.setProperty("--scale-factor", "0.5");
	for (let n = 1; n <= pages; n++) {
		const page = doc.createDiv({ cls: "page" });
		page.dataset.pageNumber = String(n);
		page.style.cssText = "position:relative;margin:10px auto;width:300px;height:400px;background:#fff";
		const canvas = page.createDiv({ cls: "canvasWrapper" }).createEl("canvas");
		canvas.width = 300;
		canvas.height = 400;
	}
	const side = box.createDiv({ cls: "pdf-sidebar-container" });
	side.dataset.view = "1";
	side.createDiv({ cls: "pdf-sidebar-content-wrapper" });
	side.createDiv({ cls: "pdf-sidebar-resizer" });
	side.addEventListener("transitionend", (ev) => {
		if (ev.target === side) box.classList.remove("sidebarMoving");
	});
	if (open === "open") box.classList.add("sidebarOpen");
	content.appendChild(outer);
	side.getBoundingClientRect = function (this: HTMLElement): DOMRect {
		boxReads++;
		return Element.prototype.getBoundingClientRect.call(this);
	};
}

function open(): void {
	viewer().classList.add("sidebarMoving", "sidebarOpen");
}

function shut(): void {
	viewer().classList.add("sidebarMoving");
	viewer().classList.remove("sidebarOpen");
}

function widen(px: number): void {
	viewer().classList.add("sidebarResizing");
	const held = Math.max(140, Math.min(px, Math.floor(viewer().clientWidth / 2)));
	viewer().style.setProperty("--sidebar-width", `${held}px`);
}

function widened(): void {
	viewer().classList.remove("sidebarResizing");
}

function outline(): void {
	panel()!.dataset.view = "2";
}

function unload(): void {
	content.empty();
}

const name = (el: Element | null): string =>
	!el ? "nothing"
	: el.closest(".pdf-sidebar-container") ? "the page panel"
	: el.closest(".handwriting-slider-pop") ? "a pop"
	: el.closest(".handwriting-mobile-tools, .handwriting-pen-pill") ? "the toolbar"
	: `${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).split(" ")[0]}`;

const at = (r: Rect): string => {
	const x = (r.left + r.right) / 2;
	const y = (r.top + r.bottom) / 2;
	const pane = rect(leaf);
	return x < pane.left || x > pane.right || y < pane.top || y > pane.bottom ? "nothing: outside the pane" : name(document.elementFromPoint(x, y));
};

function read(): PanelProbe {
	const box = shown();
	const controls = box === pill()
		? [box]
		: Array.from(box.querySelectorAll<HTMLElement>(".handwriting-mobile-tools-face button, .handwriting-tools-grip")).filter((el) => el.offsetWidth > 0);
	const blocked: string[] = [];
	for (const el of controls) {
		const hit = at(rect(el));
		if (hit !== "the toolbar") blocked.push(`${el.dataset.tipLabel ?? el.className}: ${hit}`);
	}
	return { pane: rect(leaf), box: rect(box), reach: reachNow(), middle: at(rect(box)), blocked, controls: controls.length, saved: getToolbarCorner() };
}

async function film(ms: number, begin: () => void): Promise<PanelFrame[]> {
	const out: PanelFrame[] = [];
	const port = new MessageChannel();
	const painted = (): Promise<void> =>
		new Promise((done) => {
			port.port1.onmessage = () => done();
			requestAnimationFrame(() => port.port2.postMessage(0));
		});
	await painted();
	begin();
	const end = performance.now() + ms;
	while (performance.now() < end) {
		await painted();
		const box = rect(shown());
		out.push({ left: box.left, right: box.right, reach: reachNow(), under: at(box) === "the page panel" });
	}
	return out;
}

function pen(type: string, x: number, y: number): void {
	const canvas = leaf.querySelector(".page .canvasWrapper canvas")!;
	const r = rect(canvas);
	const target = document.elementFromPoint(r.left + x, r.top + y) ?? canvas;
	target.dispatchEvent(
		new PointerEvent(type, {
			bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 77, isPrimary: true,
			clientX: r.left + x, clientY: r.top + y, buttons: type === "pointerup" ? 0 : 1, button: type === "pointermove" ? -1 : 0, pressure: 0.5,
		})
	);
}

function seedInk(): void {
	const points = Array.from({ length: 21 }, (_, i) => ({ x: 200 + 10 * i, y: 400, pressure: 0.5, t: 8 * i }));
	ink.push({ id: "one", page: 1, tool: "pen", width: 6, color: "#000000", createdAt: 1, points, bbox: computeBBox(points, 6) } as unknown as InkStroke);
}

window.addEventListener("pointerdown", (ev) => void (pointer = ev.pointerId), true);

const api = {
	build, other, load, unload, open, shut, widen, widened, outline, read, film, pen, frames, seedInk,
	place: (corner: string): void => applyToolbarPlacement(corner as ToolbarCorner),
	fold: (on: boolean): void => tools().setCollapsed(on),
	mode: (mode: "auto" | "show" | "hide"): void => setPenToolsMode(mode),
	size: (width: number, height: number): void => { leaf.style.width = `${width}px`; leaf.style.height = `${height}px`; },
	reads: (): number => boxReads,
	front: (on: boolean): void => { tab.style.display = on ? "" : "none"; },
	penInANote(): boolean {
		const was = strip();
		markPenHardwareSeen();
		return strip() !== was;
	},
	refreshInFlight(): void {
		if (!pill().classList.contains("is-anchoring")) return void requestAnimationFrame(() => api.refreshInFlight());
		caughtInFlight = true;
		controller.refreshStrip();
	},
	caught: (): boolean => caughtInFlight,
	async places(): Promise<Record<string, { x: number; y: number }>> {
		const own = getToolbarCorner();
		const out: Record<string, { x: number; y: number }> = {};
		for (const corner of [...TOOLBAR_CORNERS, ...TOOLBAR_COLUMNS]) {
			applyToolbarPlacement(corner);
			await frames(1);
			const r = rect(shown());
			out[corner] = { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
		}
		applyToolbarPlacement(own);
		await frames(1);
		return out;
	},
	cancel: (): void => void document.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: pointer })),
	name(): { shown: boolean; dx: number; dy: number } {
		const tip = leaf.querySelector<HTMLElement>(".handwriting-pill-tip")!;
		const [t, b] = [rect(tip), rect(pill())];
		return { shown: tip.classList.contains("is-showing"), dx: Math.round(t.left - b.left), dy: Math.round(t.top - b.top) };
	},
	scroller: (): HTMLElement => leaf.querySelector<HTMLElement>(".pdf-viewer-container")!,
	saved: (): string => getToolbarCorner(),
	async pop(tool: "pen" | "highlighter", hangs = false): Promise<{ box: Rect; pane: Rect; reach: number; middle: string }> {
		if (!hangs) {
			setInlineTool(tool);
			tools().openInkSlider = tool;
			tools().refreshNow();
		}
		await frames(2);
		const pop = tools()[tool === "pen" ? "penSlider" : "hlSlider"].pop;
		return { box: rect(pop), pane: rect(leaf), reach: reachNow(), middle: at(rect(pop)) };
	},
	nib(): { tool: "highlighter" | "pen"; x: number; y: number } {
		for (const tool of ["highlighter", "pen"] as const) {
			const el = tools().buttons.find((b) => b.spec.commandId === NIB[tool])!.el;
			if (el.offsetWidth === 0) continue;
			const r = rect(el);
			return { tool, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
		}
		throw new Error("no nib button on the strip");
	},
	swatch(): { x: number; y: number } | null {
		const el = strip().querySelector(".handwriting-slider-pop.is-showing .handwriting-color-swatch:not(.is-current)");
		if (!el) return null;
		const r = rect(el);
		return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
	},
	tool: (): string => getInlineTool(),
	colour: (): string => getInkColorHex(getInlineTool()),
	async tidy(collapsed: boolean): Promise<void> {
		tools().openInkSlider = null;
		tools().refreshNow();
		setInlineTool("pen");
		tools().setCollapsed(collapsed);
		await frames(2);
	},
	handle(): { x: number; y: number } {
		const el = shown() === pill() ? pill() : strip().querySelector(".handwriting-tools-grip")!;
		const r = rect(el);
		return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
	},
};

export type PanelApi = typeof api;

declare global {
	interface Window {
		__panel: PanelApi;
	}
}

window.__panel = api;
