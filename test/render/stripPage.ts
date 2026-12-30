import { MobileTools, type MobileToolsHost } from "../../src/inline/MobileTools";
import { PEN_COLORS, HIGHLIGHTER_COLORS } from "../../src/ink/InkColor";
import type { InkPreset } from "../../src/ink/InkPresets";
import type { ToolbarCorner } from "../../src/inline/ToolbarCorner";
import { installObsidianDom } from "./obsidianDom";
import { setPenToolsMode, type PenToolsMode } from "../../src/inline/PenToolsMode";
import { setNoteZoomControlsMode, type NoteZoomControlsMode } from "../../src/inline/NoteZoomControlsMode";
import { mountPenOnlyGate, setPenOnly, unmountPenOnlyGate } from "../../src/inline/PenOnlyTouch";
import * as PenOnly from "../../src/inline/PenOnlyTouch";

const fakeHost = (): MobileToolsHost => ({
	exec: () => {},
	activeTool: () => "pen",
	setPlacement: () => {},
	eraserOn: () => false,
	eraserWholeStroke: () => false,
	setEraserWholeStroke: () => {},
	lassoOn: () => false,
	spaceOn: () => false,
	panOn: () => false,
	toolColor: () => "#000000",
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
	paletteFor: () => [],
	pickColor: () => {},
	presetsFor: () => [],
	applyPreset: () => {},
	starPreset: () => {},
	forgetPreset: () => {},
	setEditorFocus: () => {},
	penInksHere: () => true,
	hasTouch: () => false,
});

export interface PopBox {
	aria: string;
	pop: { width: number; height: number };
	opacity: string;
	children: string[];
	slider: { width: number; height: number; transform: string };
	rows: Record<string, { width: number; height: number; count: number }>;
}

const box = (el: Element): { width: number; height: number } => {
	const r = el.getBoundingClientRect();
	return { width: +r.width.toFixed(2), height: +r.height.toFixed(2) };
};

interface OpenedPop {
	pane: HTMLElement;
	strip: MobileTools;
	input: HTMLInputElement;
	pop: HTMLElement;
	aria: string;
}

function openPopFor(opts: { tool: "pen" | "highlighter" | "eraser"; presets: number }): OpenedPop {
	installObsidianDom();
	document.body.innerHTML = "";
	const pane = document.createElement("div");
	pane.style.cssText = "position:relative;width:1200px;height:800px;";
	document.body.appendChild(pane);

	const nib = opts.tool === "eraser" ? "pen" : opts.tool;
	const palette = nib === "highlighter" ? HIGHLIGHTER_COLORS : PEN_COLORS;
	const saved: InkPreset[] = palette.slice(0, opts.presets).map((c) => ({
		tool: nib,
		hex: c.hex,
		name: c.name,
		size: 1,
	}));
	let eraserOn = false;
	const strip = new MobileTools(pane, {
		...fakeHost(),
		activeTool: () => nib,
		eraserOn: () => eraserOn,
		toolColor: () => palette[0]!.hex,
		paletteFor: () => palette,
		presetsFor: () => saved,
	});

	const aria =
		opts.tool === "eraser" ? "Eraser size" : nib === "pen" ? "Pen size" : "Highlighter size";
	if (opts.tool === "eraser") {
		eraserOn = true;
		strip.refreshNow();
	} else {
		const want = nib === "pen" ? "Pen" : "Highlighter";
		const btn = [...pane.querySelectorAll<HTMLElement>(".handwriting-mobile-tool")].find((b) =>
			(b.dataset.tipLabel ?? "").startsWith(want)
		);
		if (!btn) throw new Error(`no ${want} button was built`);
		btn.dispatchEvent(new PointerEvent("click", { bubbles: true, pointerType: "touch" }));
		strip.refreshNow();
	}

	const input = pane.querySelector<HTMLInputElement>(`input[aria-label="${aria}"]`);
	if (!input) throw new Error(`no slider input with aria-label ${aria}`);
	const pop = input.closest<HTMLElement>(".handwriting-slider-pop");
	if (!pop) throw new Error(`${aria} slider is not inside a slider pop`);
	if (!pop.classList.contains("is-showing")) {
		throw new Error(`the ${aria} pop did not open`);
	}
	return { pane, strip, input, pop, aria };
}

function popProbe(opts: { tool: "pen" | "highlighter" | "eraser"; presets: number }): PopBox {
	const { input, pop, aria } = openPopFor(opts);

	const rows: PopBox["rows"] = {};
	for (const cls of [
		"handwriting-pop-presets",
		"handwriting-pop-colors",
		"handwriting-mode-chips",
	]) {
		const row = pop.querySelector(`.${cls}`);
		if (row) rows[cls] = { ...box(row), count: row.children.length };
	}

	return {
		aria,
		pop: box(pop),
		opacity: getComputedStyle(pop).opacity,
		children: [...pop.children].map((k) =>
			k.classList.length > 0 ? [...k.classList].join(".") : k.tagName.toLowerCase()
		),
		slider: { ...box(input), transform: getComputedStyle(input).transform },
		rows,
	};
}

export interface ReadoutStep {
	value: string;
	text: string;
	popWidth: number;
	popHeight: number;
	trackLeft: number;
	trackWidth: number;
	numWidth: number;
	textWidth: number;
}

export interface ReadoutProbe {
	aria: string;
	min: string;
	max: string;
	steps: ReadoutStep[];
}

function readoutProbe(opts: { tool: "pen" | "highlighter" | "eraser"; presets: number }): ReadoutProbe {
	const { input, pop, aria } = openPopFor(opts);
	const num = pop.querySelector<HTMLElement>(".handwriting-slider-num");
	if (!num) throw new Error(`no readout in the ${aria} pop`);

	const min = input.min;
	const max = input.max;
	const step = Number(input.step);
	const steps: ReadoutStep[] = [];
	for (let v = Number(min); v <= Number(max) + 1e-9; v = Math.round((v + step) * 1000) / 1000) {
		input.value = String(v);
		const value = input.value;
		input.dispatchEvent(new Event("input", { bubbles: true }));
		const popBox = pop.getBoundingClientRect();
		const trackBox = input.getBoundingClientRect();
		const numBox = num.getBoundingClientRect();
		const range = document.createRange();
		range.selectNodeContents(num);
		const ink = range.getBoundingClientRect();
		steps.push({
			value,
			text: num.textContent ?? "",
			popWidth: +popBox.width.toFixed(2),
			popHeight: +popBox.height.toFixed(2),
			trackLeft: +trackBox.left.toFixed(2),
			trackWidth: +trackBox.width.toFixed(2),
			numWidth: +numBox.width.toFixed(2),
			textWidth: +ink.width.toFixed(2),
		});
	}
	return { aria, min, max, steps };
}

function buildStrip(): HTMLElement {
	installObsidianDom();
	const pane = document.createElement("div");
	pane.style.cssText = "position:relative;width:1200px;height:800px;";
	document.body.appendChild(pane);
	new MobileTools(pane, fakeHost());
	return pane;
}

let lastNoteZoomStrip: MobileTools | null = null;

function buildNoteZoomStrip(): HTMLElement {
	installObsidianDom();
	const pane = document.createElement("div");
	pane.style.cssText = "position:relative;width:1200px;height:800px;";
	document.body.appendChild(pane);
	lastNoteZoomStrip = new MobileTools(pane, {
		...fakeHost(),
		noteViewport: {
			getNoteViewportState: () => ({ zoom: 1, busy: false, fitAvailable: true }),
			zoomNoteBy: () => true,
			resetNoteZoom: () => true,
			fitHandwriting: () => "ok",
		},
	});
	return pane;
}

interface NoteZoomVisibilityProbe {
	exists: boolean;
	opacity: string;
	visibility: string;
	display: string;
	buttonCount: number;
	firstButtonFocusable: boolean;
}

function noteZoomVisibilityProbe(pane: HTMLElement, opts: { mode: NoteZoomControlsMode; inking: boolean }): NoteZoomVisibilityProbe {
	setNoteZoomControlsMode(opts.mode);
	lastNoteZoomStrip!.setInking(opts.inking);
	for (const a of document.getAnimations()) a.finish();
	const el = pane.querySelector<HTMLElement>(".handwriting-note-viewport-controls");
	if (!el) return { exists: false, opacity: "", visibility: "", display: "", buttonCount: 0, firstButtonFocusable: false };
	const cs = getComputedStyle(el);
	const buttons = [...el.querySelectorAll<HTMLButtonElement>("button")];
	const first = buttons[0] ?? null;
	first?.focus();
	const firstButtonFocusable = first !== null && document.activeElement === first;
	first?.blur();
	return {
		exists: true,
		opacity: cs.opacity,
		visibility: cs.visibility,
		display: cs.display,
		buttonCount: buttons.length,
		firstButtonFocusable,
	};
}

export interface MoreRowProbe {
	needed: boolean;
	open: boolean;
	firstRow: number;
	secondRow: number;
	content: { left: number; right: number };
	buttons: { left: number; right: number };
	slackLeft: number;
	slackRight: number;
}

function moreRowProbe(width: number): MoreRowProbe {
	installObsidianDom();
	document.body.innerHTML = "";
	const pane = document.createElement("div");
	pane.style.cssText = `position:relative;width:${width}px;height:600px;`;
	document.body.appendChild(pane);
	const strip = new MobileTools(pane, fakeHost());
	strip.refreshNow();

	const el = pane.querySelector<HTMLElement>(".handwriting-mobile-tools");
	if (!el) throw new Error("no strip was built");
	const face = el.querySelector<HTMLElement>(":scope > .handwriting-mobile-tools-face");
	if (!face) throw new Error("no strip face was built");
	const chevron = el.querySelector<HTMLElement>(".handwriting-tools-more");
	if (!chevron) throw new Error("no More chevron was built");
	chevron.dispatchEvent(new PointerEvent("click", { bubbles: true, pointerType: "touch" }));

	const row = el.querySelector<HTMLElement>(".handwriting-mobile-tools-more");
	if (!row) throw new Error("no second row was built");
	const kids = [...row.children] as HTMLElement[];
	const rects = kids.map((k) => k.getBoundingClientRect());
	const stripRect = face.getBoundingClientRect();
	const cs = getComputedStyle(face);
	const content = {
		left: stripRect.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft),
		right: stripRect.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight),
	};
	const buttons = {
		left: Math.min(...rects.map((r) => r.left)),
		right: Math.max(...rects.map((r) => r.right)),
	};
	return {
		needed: el.classList.contains("is-more-needed"),
		open: el.classList.contains("is-more-open"),
		firstRow: face.querySelectorAll(":scope > .handwriting-mobile-tool").length,
		secondRow: kids.length,
		content,
		buttons,
		slackLeft: +(buttons.left - content.left).toFixed(2),
		slackRight: +(content.right - buttons.right).toFixed(2),
	};
}

export interface StripLine {
	top: number;
	count: number;
	left: number;
	right: number;
	width: number;
	items: string[];
}

export interface StripGridProbe {
	width: number;
	classes: string[];
	wrapped: boolean;
	dividerWidths: number[];
	dividerDisplays: string[];
	dividerPlaces: { buttonsBefore: number; buttonsAfter: number }[];
	display: string;
	stripHeight: number;
	lines: StripLine[];
	moreRow: { count: number; width: number; open: boolean } | null;
	content: { left: number; right: number; width: number };
}

function gridProbe(opts: { width: number; open?: boolean }): StripGridProbe {
	installObsidianDom();
	document.body.innerHTML = "";
	const pane = document.createElement("div");
	pane.style.cssText = `position:relative;width:${opts.width}px;height:600px;`;
	document.body.appendChild(pane);
	const strip = new MobileTools(pane, fakeHost());
	strip.refreshNow();

	const el = pane.querySelector<HTMLElement>(".handwriting-mobile-tools");
	if (!el) throw new Error("no strip was built");
	if (opts.open) {
		const chevron = el.querySelector<HTMLElement>(".handwriting-tools-more");
		if (!chevron) throw new Error("no More chevron was built");
		chevron.dispatchEvent(new PointerEvent("click", { bubbles: true, pointerType: "touch" }));
	}

	const face = el.querySelector<HTMLElement>(":scope > .handwriting-mobile-tools-face");
	if (!face) throw new Error("no strip face was built");
	const inFlow = ([...face.children] as HTMLElement[]).filter((k) => {
		const cs = getComputedStyle(k);
		return cs.display !== "none" && cs.position === "static";
	});
	const row = el.querySelector<HTMLElement>(".handwriting-mobile-tools-more");
	const lines = new Map<number, HTMLElement[]>();
	for (const k of inFlow) {
		if (k === row) continue;
		const r = k.getBoundingClientRect();
		const mid = Math.round(r.top + r.height / 2);
		const held = lines.get(mid);
		if (held) held.push(k);
		else lines.set(mid, [k]);
	}
	const stripRect = face.getBoundingClientRect();
	const cs = getComputedStyle(face);
	const content = {
		left: stripRect.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft),
		right: stripRect.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight),
		width: 0,
	};
	content.width = +(content.right - content.left).toFixed(2);

	return {
		width: opts.width,
		classes: [...el.classList],
		wrapped: el.classList.contains("is-wrapped"),
		dividerWidths: [...el.querySelectorAll(".handwriting-mobile-tools-divider")].map(
			(d) => +(d as HTMLElement).getBoundingClientRect().width.toFixed(2)
		),
		dividerDisplays: [...el.querySelectorAll(".handwriting-mobile-tools-divider")].map(
			(d) => getComputedStyle(d).display
		),
		dividerPlaces: [...face.querySelectorAll<HTMLElement>(":scope > .handwriting-mobile-tools-divider")].map((divider) => {
			const slot = strip.rowOrder.indexOf(divider);
			const buttonsBefore = strip.buttons.filter(({ el: button }) =>
				button.parentElement === face
					? (button.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
					: strip.rowOrder.indexOf(button) < slot
			).length;
			return { buttonsBefore, buttonsAfter: strip.buttons.length - buttonsBefore };
		}),
		display: cs.display,
		stripHeight: +stripRect.height.toFixed(2),
		lines: [...lines.entries()]
			.sort((a, b) => a[0] - b[0])
			.map(([mid, kids]) => {
				const top = mid;
				const rects = kids.map((k) => k.getBoundingClientRect());
				const left = Math.min(...rects.map((r) => r.left));
				const right = Math.max(...rects.map((r) => r.right));
				return {
					top,
					count: kids.length,
					left: +left.toFixed(2),
					right: +right.toFixed(2),
					width: +(right - left).toFixed(2),
					items: kids.map((k) => [...k.classList].join(".")),
				};
			}),
		moreRow:
			row && getComputedStyle(row).display !== "none"
				? {
						count: row.children.length,
						width: +row.getBoundingClientRect().width.toFixed(2),
						open: el.classList.contains("is-more-open"),
					}
				: null,
		content,
	};
}

export interface DragStep {
	width: number;
	height: number;
	lines: number;
	wrapped: boolean;
	open: boolean;
}

export interface DragProbe {
	steps: DragStep[];
	settled: string[];
	mutations: number;
	cost: { callbacks: number; ms: number; loops: number };
}

let dragCost = { callbacks: 0, ms: 0, loops: 0 };
let dragArmed = false;
function armDragCost(): void {
	dragCost = { callbacks: 0, ms: 0, loops: 0 };
	if (dragArmed) return;
	dragArmed = true;
	const Native = window.ResizeObserver;
	class Counting extends Native {
		constructor(cb: ResizeObserverCallback) {
			super((entries, self) => {
				const t0 = performance.now();
				try {
					cb(entries, self);
				} finally {
					dragCost.callbacks += 1;
					dragCost.ms += performance.now() - t0;
				}
			});
		}
	}
	window.ResizeObserver = Counting as unknown as typeof ResizeObserver;
	window.addEventListener("error", (ev) => {
		if (String(ev.message).includes("ResizeObserver loop")) dragCost.loops += 1;
	});
}

function dragProbe(opts: { from: number; to: number; step: number }): Promise<DragProbe> {
	installObsidianDom();
	armDragCost();
	document.body.innerHTML = "";
	const pane = document.createElement("div");
	pane.style.cssText = `position:relative;width:${opts.from}px;height:600px;`;
	document.body.appendChild(pane);
	const strip = new MobileTools(pane, fakeHost());
	strip.refreshNow();
	const el = pane.querySelector<HTMLElement>(".handwriting-mobile-tools");
	if (!el) throw new Error("no strip was built");
	const face = el.querySelector<HTMLElement>(":scope > .handwriting-mobile-tools-face");
	if (!face) throw new Error("no strip face was built");

	const settled: string[] = [];
	let mutations = 0;
	const watch = new MutationObserver((records) => {
		mutations += records.length;
		const now = [...el.classList].sort().join(" ");
		if (settled[settled.length - 1] !== now) settled.push(now);
	});
	watch.observe(el, { attributes: true, attributeFilter: ["class"] });

	const steps: DragStep[] = [];
	return new Promise<DragProbe>((done) => {
		let w = opts.from;
		const tick = (): void => {
			const r = el.getBoundingClientRect();
			const mids = new Set<number>();
			for (const k of [...face.children] as HTMLElement[]) {
				const cs = getComputedStyle(k);
				if (cs.display === "none" || cs.position !== "static") continue;
				const b = k.getBoundingClientRect();
				mids.add(Math.round(b.top + b.height / 2));
			}
			steps.push({
				width: w,
				height: +r.height.toFixed(2),
				lines: mids.size,
				wrapped: el.classList.contains("is-wrapped"),
				open: el.classList.contains("is-more-open"),
			});
			if (w <= opts.to) {
				watch.disconnect();
				done({ steps, settled, mutations, cost: { ...dragCost } });
				return;
			}
			w -= opts.step;
			pane.style.width = `${w}px`;
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
}

export interface ClearanceProbe {
	strip: { left: number; right: number; top: number; bottom: number };
	undodged: { left: number; right: number; top: number; bottom: number };
	actions: { left: number; right: number; top: number; bottom: number };
	transform: string;
	overlaps: boolean;
	wouldOverlap: boolean;
}

export interface MobileChromeProbe {
	viewport: { width: number; height: number; dpr: number };
	pane: { left: number; right: number; top: number; bottom: number };
	strip: { left: number; right: number; top: number; bottom: number };
	grid: {
		columns: string;
		cell: string;
		buttonWidth: number;
		buttonHeight: number;
		startupColumns?: string;
		startupCell?: string;
		startupButtonWidth?: number;
	};
	header: { left: number; right: number; top: number; bottom: number };
	bottomNav: { left: number; right: number; top: number; bottom: number };
	hitsHeader: boolean;
	hitsBottomNav: boolean;
}

function buildMobileChrome(platform: "android" | "ios" = "android"): HTMLElement {
	installObsidianDom();
	document.body.innerHTML = "";
	document.body.className =
		platform === "ios"
			? "is-mobile is-tablet is-phone is-ios"
			: "is-mobile is-tablet handwriting-android";
	const pane = document.createElement("div");
	pane.className = "mobile-placement-pane";
	pane.style.cssText = "position:relative;width:100vw;height:100vh;";
	document.body.appendChild(pane);

	const header = document.createElement("div");
	header.className = "mobile-header-obstruction";
	header.style.cssText =
		"position:fixed;z-index:20;left:0;right:0;top:0;height:104px;pointer-events:none;";
	document.body.appendChild(header);

	const bottomNav = document.createElement("div");
	bottomNav.className = "mobile-bottom-nav-obstruction";
	bottomNav.style.cssText =
		"position:fixed;z-index:20;left:0;right:0;bottom:0;height:80px;pointer-events:none;";
	document.body.appendChild(bottomNav);

	const tools = new MobileTools(pane, fakeHost());
	tools.setCollapsed(false);
	tools.setCorner("top-right");
	built = tools;
	return pane;
}

function setMobileChromeState(corner: ToolbarCorner, collapsed: boolean): void {
	if (!built) throw new Error("no mobile toolbar has been built");
	built.setCollapsed(collapsed);
	built.setCorner(corner);
}

function mobileChromeProbe(pane: HTMLElement, collapsed: boolean): MobileChromeProbe {
	const strip = pane.querySelector<HTMLElement>(
		collapsed ? ".handwriting-pen-pill" : ".handwriting-mobile-tools"
	);
	const expandedStrip = pane.querySelector<HTMLElement>(".handwriting-mobile-tools");
	const header = document.querySelector<HTMLElement>(".mobile-header-obstruction");
	const bottomNav = document.querySelector<HTMLElement>(".mobile-bottom-nav-obstruction");
	if (!strip || !expandedStrip || !header || !bottomNav) {
		throw new Error("the mobile placement fixture is incomplete");
	}
	const button = expandedStrip.querySelector<HTMLElement>("button.handwriting-mobile-tool");
	if (!button) throw new Error("the mobile toolbar has no tool button");
	const box = (r: DOMRect): MobileChromeProbe["strip"] => ({
		left: r.left,
		right: r.right,
		top: r.top,
		bottom: r.bottom,
	});
	const paneBox = box(pane.getBoundingClientRect());
	const stripBox = box(strip.getBoundingClientRect());
	const headerBox = box(header.getBoundingClientRect());
	const navBox = box(bottomNav.getBoundingClientRect());
	const buttonBox = button.getBoundingClientRect();
	const stripStyle = getComputedStyle(expandedStrip);
	const intersects = (a: MobileChromeProbe["strip"], b: MobileChromeProbe["strip"]): boolean =>
		a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
	return {
		viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
		pane: paneBox,
		strip: stripBox,
		grid: {
			columns: stripStyle.getPropertyValue("--hw-strip-cols").trim(),
			cell: stripStyle.getPropertyValue("--hw-strip-cell").trim(),
			buttonWidth: buttonBox.width,
			buttonHeight: buttonBox.height,
			...(expandedStrip.dataset.startupColumns === undefined
				? {}
				: { startupColumns: expandedStrip.dataset.startupColumns }),
			...(expandedStrip.dataset.startupCell === undefined
				? {}
				: { startupCell: expandedStrip.dataset.startupCell }),
			...(expandedStrip.dataset.startupButtonWidth === undefined
				? {}
				: { startupButtonWidth: Number(expandedStrip.dataset.startupButtonWidth) }),
		},
		header: headerBox,
		bottomNav: navBox,
		hitsHeader: intersects(stripBox, headerBox),
		hitsBottomNav: intersects(stripBox, navBox),
	};
}

function buildLeaf(opts: {
	header: boolean;
	overlayHeader?: boolean;
	platform?: "android" | "ios";
	corner: ToolbarCorner;
	collapsed: boolean;
	width: number;
}): HTMLElement {
	installObsidianDom();
	document.body.innerHTML = "";
	document.body.className =
		opts.platform === "ios"
			? "is-mobile is-tablet is-phone is-ios"
			: opts.platform === "android"
				? "is-mobile is-tablet handwriting-android"
				: "";
	const leaf = document.createElement("div");
	leaf.className = "workspace-leaf-content";
	leaf.style.cssText = `position:relative;width:${opts.width}px;height:700px;`;
	const head = document.createElement("div");
	head.className = "view-header";
	head.style.cssText =
		"display:flex;align-items:center;justify-content:flex-end;height:40px;width:100%;" +
		(opts.overlayHeader ? "position:absolute;z-index:20;top:0;right:0;pointer-events:none;" : "");
	const actions = document.createElement("div");
	actions.className = "view-actions";
	actions.style.cssText =
		"display:flex;gap:4px;padding-right:8px;" +
		(opts.overlayHeader
			? "pointer-events:auto;background:var(--background-secondary);border-radius:20px;"
			: "");
	for (let i = 0; i < 2; i++) {
		const a = document.createElement("div");
		a.className = "clickable-icon view-action";
		a.style.cssText = "width:26px;height:26px;";
		actions.appendChild(a);
	}
	head.appendChild(actions);
	leaf.appendChild(head);
	const content = document.createElement("div");
	content.className = "view-content";
	content.style.cssText = "position:relative;width:100%;height:660px;";
	leaf.appendChild(content);
	document.body.appendChild(leaf);
	const pane = opts.header ? leaf : content;
	const tools = new MobileTools(pane, fakeHost());
	tools.setCorner(opts.corner);
	tools.setCollapsed(opts.collapsed);
	built = tools;
	return pane;
}

let built: MobileTools | null = null;

function setWritingVisibility(mode: PenToolsMode, inking: boolean, collapsed: boolean): void {
	if (!built) throw new Error("no leaf has been built");
	setPenToolsMode(mode);
	built.setCollapsed(collapsed);
	built.setInking(inking);
}

function reapplyCorner(corner: ToolbarCorner): void {
	if (!built) throw new Error("no leaf has been built");
	built.setCorner(corner);
}

function clearanceProbe(pane: HTMLElement, collapsed: boolean): ClearanceProbe {
	const el = pane.querySelector<HTMLElement>(
		collapsed ? ".handwriting-pen-pill" : ".handwriting-mobile-tools"
	);
	if (!el) throw new Error("no strip was built");
	const actions = document.querySelector<HTMLElement>(".view-actions");
	if (!actions) throw new Error("no view-actions was built");
	const s = el.getBoundingClientRect();
	const a = actions.getBoundingClientRect();
	const held = el.style.transform;
	el.style.transform = "";
	const bare = el.getBoundingClientRect();
	el.style.transform = held;
	const box = (r: DOMRect): ClearanceProbe["strip"] => ({
		left: r.left,
		right: r.right,
		top: r.top,
		bottom: r.bottom,
	});
	const hits = (r: DOMRect): boolean =>
		r.left < a.right && a.left < r.right && r.top < a.bottom && a.top < r.bottom;
	return {
		strip: box(s),
		undodged: box(bare),
		actions: box(a),
		transform: getComputedStyle(el).transform,
		overlaps: hits(s),
		wouldOverlap: hits(bare),
	};
}

function buildSourceViewStrip(): HTMLElement {
	installObsidianDom();
	const content = document.createElement("div");
	content.className = "view-content";
	content.style.cssText = "position:relative;width:1200px;height:800px;";
	document.body.appendChild(content);
	const pane = document.createElement("div");
	pane.className = "markdown-source-view";
	pane.style.cssText = "position:relative;width:1200px;height:800px;";
	content.appendChild(pane);
	new MobileTools(pane, {
		...fakeHost(),
		noteViewport: {
			getNoteViewportState: () => ({ zoom: 1, busy: false, fitAvailable: true }),
			zoomNoteBy: () => true,
			resetNoteZoom: () => true,
			fitHandwriting: () => "ok",
		},
	});
	return pane;
}

export interface SourceViewBox {
	found: boolean;
	width: number;
	height: number;
	containerType: string;
}

export interface SourceViewStripProbe {
	strip: SourceViewBox;
	controlYs: number[];
	pillTip: SourceViewBox;
	zoomBar: SourceViewBox;
}

async function sourceViewStripProbe(pane: HTMLElement): Promise<SourceViewStripProbe> {
	await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
	const read = (cls: string): SourceViewBox => {
		const el = pane.querySelector<HTMLElement>(`:scope > .${cls}`);
		if (!el) return { found: false, width: 0, height: 0, containerType: "" };
		const r = el.getBoundingClientRect();
		return {
			found: true,
			width: +r.width.toFixed(2),
			height: +r.height.toFixed(2),
			containerType: getComputedStyle(el).containerType,
		};
	};
	const face = pane.querySelector<HTMLElement>(":scope > .handwriting-mobile-tools > .handwriting-mobile-tools-face");
	const controlYs = face
		? Array.from(face.children)
				.filter((c): c is HTMLElement => c instanceof HTMLElement && c.getBoundingClientRect().width > 0)
				.map((c) => {
					const r = c.getBoundingClientRect();
					return +(r.top + r.height / 2).toFixed(2);
				})
		: [];
	return {
		strip: read("handwriting-mobile-tools"),
		controlYs,
		pillTip: read("handwriting-pill-tip"),
		zoomBar: read("handwriting-note-viewport-controls"),
	};
}

function penOnlyStripProbe(): {
	pane: { left: number; right: number; height: number };
	toolbarZ: string;
	shown: Array<{ side: string; left: number; right: number; width: number; height: number; position: string; pointerEvents: string; zIndex: string; aria: string | null; hitsStrip: boolean }>;
	after: number;
} {
	const pane = (window as unknown as { __pane: HTMLElement }).__pane;
	const scroller = pane.appendChild(document.createElement("div"));
	const owner = {};
	setPenOnly(true);
	mountPenOnlyGate(owner, scroller, window, () => false, { host: () => pane, canvasOn: () => true });
	const box = pane.getBoundingClientRect();
	const bar = pane.querySelector<HTMLElement>(".handwriting-mobile-tools");
	const shown = [...pane.querySelectorAll<HTMLElement>(".handwriting-pen-only-strip")].map((el) => {
		const r = el.getBoundingClientRect();
		const cs = getComputedStyle(el);
		const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
		return {
			side: el.classList.contains("is-left") ? "left" : el.classList.contains("is-right") ? "right" : "none",
			left: r.left,
			right: r.right,
			width: r.width,
			height: r.height,
			position: cs.position,
			pointerEvents: cs.pointerEvents,
			zIndex: cs.zIndex,
			aria: el.getAttribute("aria-hidden"),
			hitsStrip: hit === el,
		};
	});
	setPenOnly(false);
	const after = pane.querySelectorAll(".handwriting-pen-only-strip").length;
	unmountPenOnlyGate(owner);
	return { pane: { left: box.left, right: box.right, height: box.height }, toolbarZ: bar ? getComputedStyle(bar).zIndex : "", shown, after };
}

interface ReadingStrip {
	side: string;
	left: number;
	right: number;
	top: number;
	width: number;
	height: number;
	position: string;
	pointerEvents: string;
	zIndex: string;
	aria: string | null;
	hitsStrip: boolean;
}

function penOnlyReadingProbe(): {
	view: { left: number; right: number; top: number; height: number };
	hostPosition: string;
	shown: ReadingStrip[];
	scrolled: ReadingStrip[];
	drag: { kept: boolean[]; scrollBefore: number; scrollAfter: number };
	free: { kept: boolean[]; scrollBefore: number; scrollAfter: number };
	after: { strips: number; hostClass: boolean; hostPosition: string };
} {
	const reading = PenOnly as Partial<typeof PenOnly>;
	const el = (parent: HTMLElement, cls: string, css: string): HTMLElement => {
		const d = parent.appendChild(document.createElement("div"));
		d.className = cls;
		d.style.cssText = css;
		return d;
	};
	const leaf = el(document.body, "workspace-leaf-content", "position:absolute;left:100px;top:100px;width:600px;height:440px;z-index:1000;background:#fff;");
	leaf.setAttribute("data-type", "markdown");
	el(leaf, "view-header", "height:40px;");
	const content = el(leaf, "view-content", "height:400px;");
	const view = el(content, "markdown-reading-view", "height:100%;");
	const scroller = el(view, "markdown-preview-view markdown-rendered", "height:100%;overflow-y:auto;");
	const text = el(scroller, "", "height:3000px;");
	setPenOnly(true);
	reading.mountPenOnlyReading?.(window, () => false);
	const box = view.getBoundingClientRect();
	const read = (): ReadingStrip[] =>
		[...view.querySelectorAll<HTMLElement>(".handwriting-pen-only-strip")].map((s) => {
			const r = s.getBoundingClientRect();
			const cs = getComputedStyle(s);
			const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
			return {
				side: s.classList.contains("is-left") ? "left" : s.classList.contains("is-right") ? "right" : "none",
				left: r.left,
				right: r.right,
				top: r.top,
				width: r.width,
				height: r.height,
				position: cs.position,
				pointerEvents: cs.pointerEvents,
				zIndex: cs.zIndex,
				aria: s.getAttribute("aria-hidden"),
				hitsStrip: hit === s,
			};
		});
	const shown = read();
	const hostPosition = getComputedStyle(view).position;
	scroller.scrollTop = 500;
	const scrolled = read();
	const pen = (type: string, x: number, y: number, id: number): boolean =>
		!(document.elementFromPoint(x, y) ?? text).dispatchEvent(new PointerEvent(type, { pointerType: "pen", pointerId: id, clientX: x, clientY: y, bubbles: true, cancelable: true }));
	const stroke = (x: number, id: number): boolean[] => {
		const y0 = box.top + 300;
		const kept = [pen("pointerdown", x, y0, id)];
		for (let dy = 50; dy <= 200; dy += 50) kept.push(pen("pointermove", x, y0 - dy, id));
		kept.push(pen("pointerup", x, y0 - 200, id));
		return kept;
	};
	const dragBefore = scroller.scrollTop;
	const dragKept = stroke(box.left + 8, 7);
	const drag = { kept: dragKept, scrollBefore: dragBefore, scrollAfter: scroller.scrollTop };
	const freeBefore = scroller.scrollTop;
	const freeKept = stroke(box.left + 56, 8);
	const free = { kept: freeKept, scrollBefore: freeBefore, scrollAfter: scroller.scrollTop };
	setPenOnly(false);
	const after = { strips: view.querySelectorAll(".handwriting-pen-only-strip").length, hostClass: view.classList.contains("handwriting-pen-only-reading"), hostPosition: getComputedStyle(view).position };
	reading.unmountPenOnlyReading?.(window);
	leaf.remove();
	return { view: { left: box.left, right: box.right, top: box.top, height: box.height }, hostPosition, shown, scrolled, drag, free, after };
}

declare global {
	interface Window {
		__hw: {
			penOnlyStripProbe: typeof penOnlyStripProbe;
			penOnlyReadingProbe: typeof penOnlyReadingProbe;
			buildSourceViewStrip: typeof buildSourceViewStrip;
			sourceViewStripProbe: typeof sourceViewStripProbe;
			setWritingVisibility: typeof setWritingVisibility;
			buildStrip: typeof buildStrip;
			buildLeaf: typeof buildLeaf;
			buildMobileChrome: typeof buildMobileChrome;
			setMobileChromeState: typeof setMobileChromeState;
			clearanceProbe: typeof clearanceProbe;
			mobileChromeProbe: typeof mobileChromeProbe;
			reapplyCorner: typeof reapplyCorner;
			popProbe: typeof popProbe;
			readoutProbe: typeof readoutProbe;
			moreRowProbe: typeof moreRowProbe;
			gridProbe: typeof gridProbe;
			dragProbe: typeof dragProbe;
			buildNoteZoomStrip: typeof buildNoteZoomStrip;
			noteZoomVisibilityProbe: typeof noteZoomVisibilityProbe;
		};
	}
}

window.__hw = {
	penOnlyStripProbe,
	penOnlyReadingProbe,
	buildSourceViewStrip,
	sourceViewStripProbe,
	setWritingVisibility,
	buildStrip,
	buildLeaf,
	buildMobileChrome,
	setMobileChromeState,
	clearanceProbe,
	mobileChromeProbe,
	reapplyCorner,
	popProbe,
	readoutProbe,
	moreRowProbe,
	gridProbe,
	dragProbe,
	buildNoteZoomStrip,
	noteZoomVisibilityProbe,
};
