import { MobileTools, type MobileToolsHost } from "../../src/inline/MobileTools";
import type { ToolbarCorner } from "../../src/inline/ToolbarCorner";
import { PEN_COLORS } from "../../src/ink/InkColor";
import { installObsidianDom } from "./obsidianDom";

export interface Rect {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export interface CoverBuild {
	corner: ToolbarCorner;
	width: number;
	height: number;
	collapsed: boolean;
}

export interface CoverProbe {
	leaf: Rect;
	box: Rect;
	undodged: Rect;
	title: Rect;
	actions: Rect;
	pdfToolbar: Rect;
	viewer: Rect;
}

const host = (): MobileToolsHost => ({
	exec: () => {},
	activeTool: () => "pen",
	setPlacement: () => {},
	eraserOn: () => false,
	eraserWholeStroke: () => false,
	setEraserWholeStroke: () => {},
	lassoOn: () => false,
	spaceOn: () => false,
	panOn: () => false,
	toolColor: () => PEN_COLORS[0]!.hex,
	eraserRadiusPx: () => 10,
	setEraserRadiusPx: () => {},
	inkSizeMult: () => 1,
	setInkSizeMult: () => {},
	canUndo: () => false,
	canRedo: () => false,
	canPasteInk: () => false,
	mouseInkOn: () => false,
	armMouseInkQuietly: () => {},
	disarmMouseInkQuietly: () => {},
	toast: () => {},
	recordingOn: () => false,
	hasInkSelection: () => false,
	paletteFor: () => PEN_COLORS,
	pickColor: () => {},
	presetsFor: () => [],
	applyPreset: () => {},
	starPreset: () => {},
	forgetPreset: () => {},
	setEditorFocus: () => {},
	penInksHere: () => true,
	hasTouch: () => false,
});

let strip: MobileTools | null = null;
let leaf: HTMLElement | null = null;

const rectOf = (el: Element): Rect => {
	const r = el.getBoundingClientRect();
	return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
};

const union = (rs: Rect[]): Rect => ({
	left: Math.min(...rs.map((r) => r.left)),
	right: Math.max(...rs.map((r) => r.right)),
	top: Math.min(...rs.map((r) => r.top)),
	bottom: Math.max(...rs.map((r) => r.bottom)),
});

const frames = (): Promise<void> =>
	new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

function div(parent: HTMLElement, cls: string, text?: string): HTMLElement {
	const el = document.createElement("div");
	el.className = cls;
	if (text !== undefined) el.textContent = text;
	parent.appendChild(el);
	return el;
}

function icon(parent: HTMLElement, cls: string): void {
	const glyph = document.createElement("span");
	glyph.style.cssText = "display:block;width:16px;height:16px;";
	div(parent, `clickable-icon ${cls}`).appendChild(glyph);
}

function build(opts: CoverBuild): void {
	strip?.destroy();
	strip = null;
	installObsidianDom();
	document.body.innerHTML = "";
	document.body.className = "";

	leaf = document.createElement("div");
	leaf.className = "workspace-leaf-content";
	leaf.setAttribute("data-type", "pdf");
	leaf.style.cssText = `width:${opts.width}px;height:${opts.height}px;`;

	const head = div(leaf, "view-header");
	const nav = div(div(head, "view-header-left"), "view-header-nav-buttons");
	icon(nav, "nav-back");
	icon(nav, "nav-forward");
	const titleBox = div(head, "view-header-title-container");
	const parent = div(titleBox, "view-header-title-parent");
	for (const folder of ["Papers", "Reading"]) {
		div(parent, "view-header-breadcrumb", folder);
		div(parent, "view-header-breadcrumb-separator", "/");
	}
	div(titleBox, "view-header-title", "Paper");
	const actions = div(head, "view-actions");
	for (let i = 0; i < 3; i++) icon(actions, "view-action");

	const content = div(leaf, "view-content");
	const container = div(content, "pdf-container");
	const bar = div(container, "pdf-toolbar");
	for (const side of ["pdf-toolbar-left", "pdf-toolbar-right"]) {
		const group = div(bar, side);
		icon(group, "pdf-toolbar-button");
		icon(group, "pdf-toolbar-button");
	}
	icon(div(container, "pdf-findbar pdf-toolbar mod-hidden"), "pdf-toolbar-button");
	div(container, "pdf-viewer-container");
	document.body.appendChild(leaf);

	strip = new MobileTools(leaf, host());
	strip.setCollapsed(opts.collapsed);
	strip.setCorner(opts.corner);
}

async function measure(): Promise<CoverProbe> {
	await frames();
	if (!leaf) throw new Error("nothing was built");
	const el = leaf.querySelector<HTMLElement>(":scope > .handwriting-mobile-tools");
	const pill = leaf.querySelector<HTMLElement>(":scope > .handwriting-pen-pill");
	if (!el || !pill) throw new Error("no strip was built");
	const shown = el.classList.contains("is-collapsed") ? pill : el;
	const box = rectOf(shown);
	const held = shown.style.transform;
	shown.style.transform = "";
	const undodged = rectOf(shown);
	shown.style.transform = held;
	const path = [...leaf.querySelectorAll(".view-header-title-parent, .view-header-title")];
	return {
		leaf: rectOf(leaf),
		box,
		undodged,
		title: union(path.map(rectOf)),
		actions: rectOf(leaf.querySelector(".view-actions")!),
		pdfToolbar: rectOf(leaf.querySelector(".pdf-toolbar:not(.pdf-findbar)")!),
		viewer: rectOf(leaf.querySelector(".pdf-viewer-container")!),
	};
}

declare global {
	interface Window {
		__cover: { build: typeof build; measure: typeof measure };
	}
}

window.__cover = { build, measure };
