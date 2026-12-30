import { MobileTools, type MobileToolsHost } from "../../src/inline/MobileTools";
import { ensureNoteZoomControls, type NoteZoomControls } from "../../src/inline/NoteZoomControls";
import { setNoteZoomControlsMode } from "../../src/inline/NoteZoomControlsMode";
import { restorePenHardwareEverSeen } from "../../src/inline/PenToolsMode";
import { PEN_COLORS } from "../../src/ink/InkColor";
import { installObsidianDom } from "./obsidianDom";

export type Edge = "left-edge" | "right-edge";

export interface Rect {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export interface ColumnBuild {
	kind: "note" | "pdf";
	corner: Edge;
	width: number;
	height: number;
	zoomBar?: "show" | "hide";
	body?: string;
	penSeen?: boolean;
}

export interface ColumnItem {
	label: string;
	rect: Rect;
}

export interface ColumnProbe {
	pane: Rect;
	strip: Rect;
	undodged: Rect;
	transform: string;
	classes: { column: boolean; wrapped: boolean; moreNeeded: boolean };
	zoomBar: Rect | null;
	actions: Rect;
	items: ColumnItem[];
	moreIds: string[];
}

export interface PopReading {
	opened: boolean;
	pop: Rect;
	button: Rect;
	strip: Rect;
	pane: Rect;
}

export interface TipReading {
	shown: boolean;
	label: string;
	tip: Rect;
	lines: number;
	button: Rect;
	strip: Rect;
	pane: Rect;
}

export interface PillReading {
	collapseBtn: Rect;
	pill: Rect;
	pillShown: boolean;
	pane: Rect;
}

export interface MoreReading {
	open: boolean;
	row: Rect;
	strip: Rect;
	pane: Rect;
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
let zoom: NoteZoomControls | null = null;
let pane: HTMLElement | null = null;

const rectOf = (el: Element): Rect => {
	const r = el.getBoundingClientRect();
	return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
};

const frames = (): Promise<void> =>
	new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

function stripEl(): HTMLElement {
	const el = pane?.querySelector<HTMLElement>(":scope > .handwriting-mobile-tools");
	if (!el) throw new Error("no strip was built");
	return el;
}

function faceEl(): HTMLElement {
	const face = stripEl().querySelector<HTMLElement>(":scope > .handwriting-mobile-tools-face");
	if (!face) throw new Error("no strip face was built");
	return face;
}

function build(opts: ColumnBuild): void {
	strip?.destroy();
	zoom?.destroy();
	strip = null;
	zoom = null;
	installObsidianDom();
	document.body.innerHTML = "";
	document.body.className = opts.body ?? "";
	if (opts.penSeen === true) restorePenHardwareEverSeen();

	const leaf = document.createElement("div");
	leaf.className = "workspace-leaf-content";
	leaf.style.cssText = `position:relative;width:${opts.width}px;height:${opts.height}px;`;
	const head = document.createElement("div");
	head.className = "view-header";
	head.style.cssText = "display:flex;align-items:center;justify-content:flex-end;height:40px;width:100%;";
	const actions = document.createElement("div");
	actions.className = "view-actions";
	actions.style.cssText = "display:flex;gap:4px;padding-right:8px;";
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
	content.style.cssText = `position:relative;width:100%;height:${opts.height - 40}px;`;
	leaf.appendChild(content);
	document.body.appendChild(leaf);

	if (opts.kind === "pdf") {
		pane = leaf;
		strip = new MobileTools(leaf, host());
	} else {
		const chrome = document.createElement("div");
		chrome.className = "markdown-source-view";
		chrome.style.cssText = "position:relative;width:100%;height:100%;";
		content.appendChild(chrome);
		pane = chrome;
		setNoteZoomControlsMode(opts.zoomBar === "hide" ? "hide" : "show");
		zoom = ensureNoteZoomControls(null, chrome, () => chrome, {
			noteViewport: {
				getNoteViewportState: () => ({ zoom: 1, busy: false, fitAvailable: true }),
				zoomNoteBy: () => true,
				resetNoteZoom: () => true,
				fitHandwriting: () => "ok",
			},
			notePath: () => "note.md",
		});
		strip = new MobileTools(chrome, host());
	}
	strip.setCollapsed(false);
	strip.setCorner(opts.corner);
}

async function measure(): Promise<ColumnProbe> {
	await frames();
	if (!pane) throw new Error("nothing was built");
	const el = stripEl();
	const face = faceEl();
	const s = rectOf(el);
	const held = el.style.transform;
	el.style.transform = "";
	const bare = rectOf(el);
	el.style.transform = held;
	const bar = pane.querySelector<HTMLElement>(":scope > .handwriting-note-viewport-controls");
	const barShown = bar !== null && getComputedStyle(bar).display !== "none";
	const actions = document.querySelector<HTMLElement>(".view-actions");
	if (!actions) throw new Error("no view-actions was built");
	const more = el.querySelector<HTMLElement>(".handwriting-mobile-tools-more");
	const items = ([...face.children] as HTMLElement[])
		.filter((k) => {
			const cs = getComputedStyle(k);
			return cs.display !== "none" && cs.position === "static" && k !== more;
		})
		.map((k) => ({
			label: k.dataset.tipLabel ?? [...k.classList].join("."),
			rect: rectOf(k),
		}));
	return {
		pane: rectOf(pane),
		strip: s,
		undodged: bare,
		transform: getComputedStyle(el).transform,
		classes: {
			column: el.classList.contains("is-column"),
			wrapped: el.classList.contains("is-wrapped"),
			moreNeeded: el.classList.contains("is-more-needed"),
		},
		zoomBar: barShown ? rectOf(bar!) : null,
		actions: rectOf(actions),
		items,
		moreIds: more ? ([...more.children] as HTMLElement[]).map((k) => k.dataset.tipLabel ?? k.className) : [],
	};
}

async function setCorner(corner: Edge): Promise<ColumnProbe> {
	if (!strip) throw new Error("nothing was built");
	strip.setCorner(corner);
	return measure();
}

async function setZoomBar(mode: "show" | "hide"): Promise<ColumnProbe> {
	setNoteZoomControlsMode(mode);
	await frames();
	return measure();
}

function buttonIn(face: HTMLElement, startsWith: string): HTMLElement {
	const btn = [...face.querySelectorAll<HTMLElement>(":scope > .handwriting-mobile-tool")].find((b) =>
		(b.dataset.tipLabel ?? "").startsWith(startsWith)
	);
	if (!btn) throw new Error(`no ${startsWith} button on the column's face`);
	return btn;
}

async function openPenPop(): Promise<PopReading> {
	await frames();
	const face = faceEl();
	const btn = buttonIn(face, "Pen");
	btn.dispatchEvent(new PointerEvent("click", { bubbles: true, pointerType: "touch" }));
	strip!.refreshNow();
	const input = stripEl().querySelector<HTMLInputElement>('input[aria-label="Pen size"]');
	const pop = input?.closest<HTMLElement>(".handwriting-slider-pop");
	if (!pop) throw new Error("the pen's slider is not inside a slider pop");
	return {
		opened: pop.classList.contains("is-showing"),
		pop: rectOf(pop),
		button: rectOf(btn),
		strip: rectOf(stripEl()),
		pane: rectOf(pane!),
	};
}

async function hoverTip(which: string): Promise<TipReading> {
	await frames();
	const labelled = ([...faceEl().children] as HTMLElement[]).filter(
		(k) => k.dataset.tipLabel && k.getBoundingClientRect().height > 0
	);
	const btn = which === "first" ? labelled[0] : which === "last" ? labelled[labelled.length - 1] : labelled.find((k) => k.dataset.tipLabel!.startsWith(which));
	if (!btn) throw new Error("no labelled control on the face");
	const real = window.setTimeout;
	let beat: (() => void) | null = null;
	window.setTimeout = ((fn: () => void) => {
		beat = fn;
		return 0;
	}) as unknown as typeof window.setTimeout;
	try {
		btn.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
	} finally {
		window.setTimeout = real;
	}
	if (!beat) throw new Error("hovering did not start the tip's timer");
	(beat as () => void)();
	const tip = stripEl().querySelector<HTMLElement>(".handwriting-strip-tip");
	if (!tip) throw new Error("no strip tip was built");
	const words = document.createRange();
	words.selectNodeContents(tip);
	return {
		shown: tip.classList.contains("is-showing"),
		label: btn.dataset.tipLabel ?? "",
		tip: rectOf(tip),
		lines: new Set([...words.getClientRects()].map((r) => Math.round(r.top))).size,
		button: rectOf(btn),
		strip: rectOf(stripEl()),
		pane: rectOf(pane!),
	};
}

async function openMore(): Promise<MoreReading> {
	await frames();
	const el = stripEl();
	const chevron = el.querySelector<HTMLElement>(".handwriting-tools-more");
	if (!chevron) throw new Error("no More chevron was built");
	chevron.dispatchEvent(new PointerEvent("click", { bubbles: true, pointerType: "touch" }));
	const row = el.querySelector<HTMLElement>(".handwriting-mobile-tools-more");
	if (!row) throw new Error("no More group was built");
	return { open: el.classList.contains("is-more-open"), row: rectOf(row), strip: rectOf(el), pane: rectOf(pane!) };
}

async function collapse(): Promise<PillReading> {
	await frames();
	const btn = stripEl().querySelector<HTMLElement>(".handwriting-tools-collapse");
	if (!btn) throw new Error("no collapse button was built");
	const collapseBtn = rectOf(btn);
	strip!.setCollapsed(true);
	await frames();
	const pill = pane!.querySelector<HTMLElement>(":scope > .handwriting-pen-pill");
	if (!pill) throw new Error("no pill was built");
	return {
		collapseBtn,
		pill: rectOf(pill),
		pillShown: getComputedStyle(pill).display !== "none",
		pane: rectOf(pane!),
	};
}

declare global {
	interface Window {
		__col: {
			build: typeof build;
			measure: typeof measure;
			setCorner: typeof setCorner;
			setZoomBar: typeof setZoomBar;
			openPenPop: typeof openPenPop;
			hoverTip: typeof hoverTip;
			openMore: typeof openMore;
			collapse: typeof collapse;
		};
	}
}

window.__col = { build, measure, setCorner, setZoomBar, openPenPop, hoverTip, openMore, collapse };
