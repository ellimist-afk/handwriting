import { MobileTools, setToolbarBlocks, type MobileToolsHost } from "../../src/inline/MobileTools";
import { FIXED_TOOL_IDS, movableIds, TOOLBAR_END_SLOTS } from "../../src/inline/MobileToolsButtons";
import { markPenHardwareSeen, setPenToolsMode } from "../../src/inline/PenToolsMode";
import { PEN_COLORS } from "../../src/ink/InkColor";
import type { ToolbarCorner } from "../../src/inline/ToolbarCorner";
import { installObsidianDom } from "./obsidianDom";

export interface Rect {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export interface EveryButtonBuild {
	corner: ToolbarCorner;
	width: number;
	height: number;
	unset?: boolean;
}

export interface EveryButtonItem {
	id: string;
	place: "face" | "more";
	rect: Rect;
	shown: boolean;
	inPane: boolean;
	takesTap: boolean;
}

export interface EveryButtonProbe {
	pane: Rect;
	strip: Rect;
	classes: { column: boolean; wrapped: boolean; moreNeeded: boolean; moreOpen: boolean };
	built: string[];
	asked: string[];
	buttons: EveryButtonItem[];
	columns: number;
	lines: number;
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
	canUndo: () => true,
	canRedo: () => true,
	canPasteInk: () => true,
	mouseInkOn: () => false,
	armMouseInkQuietly: () => {},
	disarmMouseInkQuietly: () => {},
	toast: () => {},
	recordingOn: () => false,
	hasInkSelection: () => true,
	paletteFor: () => PEN_COLORS,
	pickColor: () => {},
	presetsFor: () => [],
	applyPreset: () => {},
	starPreset: () => {},
	forgetPreset: () => {},
	setEditorFocus: () => {},
	penInksHere: () => true,
	hasTouch: () => false,
	canInsertBlock: () => true,
});

let strip: MobileTools | null = null;
let pane: HTMLElement | null = null;
let unset = false;

const rectOf = (el: Element): Rect => {
	const r = el.getBoundingClientRect();
	return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
};

const frames = (): Promise<void> =>
	new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

function everyButtonOn(): { middle: string[]; end: string[] } {
	const all = movableIds();
	const cut = all.length - TOOLBAR_END_SLOTS;
	return { middle: all.slice(0, cut), end: all.slice(cut) };
}

function build(opts: EveryButtonBuild): void {
	strip?.destroy();
	strip = null;
	installObsidianDom();
	document.body.innerHTML = "";
	document.body.className = "";
	markPenHardwareSeen();
	setPenToolsMode("show");
	unset = opts.unset === true;
	setToolbarBlocks(unset ? null : everyButtonOn());
	pane = document.createElement("div");
	pane.style.cssText = `position:relative;width:${opts.width}px;height:${opts.height}px;`;
	document.body.appendChild(pane);
	strip = new MobileTools(pane, host());
	strip.setCollapsed(false);
	strip.setCorner(opts.corner);
}

async function measure(): Promise<EveryButtonProbe> {
	await frames();
	if (!pane || !strip) throw new Error("nothing was built");
	const el = pane.querySelector<HTMLElement>(":scope > .handwriting-mobile-tools");
	if (!el) throw new Error("no strip was built");
	const face = el.querySelector<HTMLElement>(":scope > .handwriting-mobile-tools-face");
	if (!face) throw new Error("no strip face was built");
	const paneBox = rectOf(pane);
	const buttons = strip.buttons.map(({ el: b, spec }): EveryButtonItem => {
		const rect = rectOf(b);
		const shown = b.getClientRects().length > 0 && getComputedStyle(b).visibility === "visible";
		const inPane = rect.left >= paneBox.left - 0.5 && rect.right <= paneBox.right + 0.5 && rect.top >= paneBox.top - 0.5 && rect.bottom <= paneBox.bottom + 0.5;
		const at = shown ? document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2) : null;
		return { id: spec.commandId, place: b.parentElement === face ? "face" : "more", rect, shown, inPane, takesTap: at !== null && b.contains(at) };
	});
	const distinct = (values: number[]): number => {
		const seen: number[] = [];
		for (const v of values) if (!seen.some((s) => Math.abs(s - v) <= 2)) seen.push(v);
		return seen.length;
	};
	const onFace = buttons.filter((b) => b.place === "face" && b.shown);
	return {
		pane: paneBox,
		strip: rectOf(el),
		classes: {
			column: el.classList.contains("is-column"),
			wrapped: el.classList.contains("is-wrapped"),
			moreNeeded: el.classList.contains("is-more-needed"),
			moreOpen: el.classList.contains("is-more-open"),
		},
		built: strip.buttons.map(({ spec }) => spec.commandId),
		asked: unset ? strip.buttons.map(({ spec }) => spec.commandId) : [...FIXED_TOOL_IDS, ...movableIds()],
		buttons,
		columns: distinct(onFace.map((b) => (b.rect.left + b.rect.right) / 2)),
		lines: distinct(onFace.map((b) => (b.rect.top + b.rect.bottom) / 2)),
	};
}

async function openMore(): Promise<EveryButtonProbe> {
	await frames();
	const chevron = pane?.querySelector<HTMLElement>(".handwriting-tools-more");
	if (!chevron) throw new Error("no More chevron was built");
	chevron.dispatchEvent(new PointerEvent("click", { bubbles: true, pointerType: "touch" }));
	return measure();
}

declare global {
	interface Window {
		__every: { build: typeof build; measure: typeof measure; openMore: typeof openMore };
	}
}

window.__every = { build, measure, openMore };
