import {
	MobileTools,
	normalizeFoldOrder,
	onStripFoldOrderChange,
	setToolbarBlocks,
	setStripFoldOrder,
	type MobileToolsHost,
} from "../../src/inline/MobileTools";
import { type ToolbarBlocks } from "../../src/inline/MobileToolsButtons";
import { FoldOrderControl, detectStripWidth } from "../../src/inline/FoldOrderControl";
import { installObsidianDom } from "./obsidianDom";
import HandwritingPlugin, { HandwritingSettingTab } from "../../src/main";
import { restorePenHardwareEverSeen } from "../../src/inline/PenToolsMode";

let fingerAvailable = false;
const fakeHost = (): MobileToolsHost => ({
	fingerInkAvailable: () => fingerAvailable,
	exec: () => {},
	setPlacement: () => {},
	activeTool: () => "pen",
	eraserOn: () => false,
	eraserWholeStroke: () => false,
	setEraserWholeStroke: () => {},
	lassoOn: () => false,
	spaceOn: () => false,
	panOn: () => false,
	toolColor: () => "#3b7dd8",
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

export interface FoldOrderOptions {
	realSettings?: boolean;
	initialOrder?: string[];
	initialBlocks?: ToolbarBlocks | null | "fresh";
	fingerAvailable?: boolean;
	corner?: Parameters<MobileTools["setCorner"]>[0];
	realStrip: boolean;
	modalWidth: number;
	sidebar?: number;
	sidebarStrip?: boolean;
	collapsed?: boolean;
	modalFluid?: boolean;
	noWorkspace?: boolean;
	noActiveLeaf?: boolean;
	penSeen?: boolean;
}

export interface FoldProbe {
	winInnerWidth: number;
	detected: number;
	branchStripParent: number | null;
	branchEditorPane: number | null;
	branchWorkspaceRoot: number | null;
	controlRootWidth: number;
	paneStyleWidth: string;
	paneClientWidth: number;
	bar: string[];
	arrows: string[];
	spoken: string[];
	caption: string;
	previewSecondRow: string[];
	previewFirstRow: string[];
	stripOffsetWidth: number;
	stripAvailable: number;
}

let control: FoldOrderControl | null = null;
let editorStrip: MobileTools | null = null;
let sideStrip: MobileTools | null = null;
let root: HTMLElement | null = null;
let saved: string[] = [];
let savedBlocks: ToolbarBlocks | null = null;

function buildFoldOrder(opts: FoldOrderOptions): void {
	installObsidianDom();
	document.body.innerHTML = "";
	saved = normalizeFoldOrder(opts.initialOrder ?? []);
	fingerAvailable = opts.fingerAvailable === true;
	if (opts.penSeen === true) restorePenHardwareEverSeen();
	setStripFoldOrder(saved);
	savedBlocks = opts.initialBlocks === "fresh" ? null : opts.initialBlocks ?? null;
	setToolbarBlocks(savedBlocks);
	document.documentElement.style.cssText = "overflow:hidden;";
	document.body.style.cssText = "margin:0;overflow:hidden;display:flex;";

	const notePane = (active: boolean): HTMLElement => {
		const leaf = document.createElement("div");
		leaf.className = active ? "workspace-leaf mod-active" : "workspace-leaf";
		leaf.style.cssText = "width:100%;height:100%;";
		const pane = document.createElement("div");
		pane.className = "markdown-source-view mod-cm6";
		pane.style.cssText = "position:relative;width:100%;height:100%;";
		const cm = document.createElement("div");
		cm.className = "cm-editor";
		cm.style.cssText = "width:100%;height:100%;";
		pane.appendChild(cm);
		leaf.appendChild(pane);
		return leaf;
	};

	if (opts.sidebar !== undefined) {
		const side = document.createElement("div");
		side.className = "workspace-split mod-horizontal mod-left-split";
		side.style.cssText = `flex:0 0 ${opts.sidebar}px;height:100vh;overflow:hidden;`;
		document.body.appendChild(side);
		if (opts.sidebarStrip === true) {
			const sideLeaf = notePane(false);
			side.appendChild(sideLeaf);
			const sidePane = sideLeaf.querySelector<HTMLElement>(".markdown-source-view");
			if (sidePane) sideStrip = new MobileTools(sidePane, fakeHost());
		}
	}
	if (opts.noWorkspace !== true) {
		const split = document.createElement("div");
		split.className = "workspace-split mod-root";
		split.style.cssText = "flex:1 1 auto;min-width:0;height:100vh;";
		const leaf = notePane(opts.noActiveLeaf !== true);
		split.appendChild(leaf);
		document.body.appendChild(split);
		const pane = leaf.querySelector<HTMLElement>(".markdown-source-view");
		if (opts.realStrip && pane) {
			editorStrip = new MobileTools(pane, fakeHost());
			if (opts.collapsed === true) editorStrip.setCollapsed(true);
		}
	}

	onStripFoldOrderChange(() => {
		const rebuild = (strip: MobileTools | null) => {
			if (!strip?.stale()) return strip;
			const parent = strip.el.parentElement!;
			strip.destroy();
			return new MobileTools(parent, fakeHost());
		};
		editorStrip = rebuild(editorStrip);
		if (opts.collapsed) editorStrip?.setCollapsed(true);
		sideStrip = rebuild(sideStrip);
	});

	const modal = document.createElement("div");
	modal.className = "modal";
	modal.style.cssText =
		"position:fixed;top:0;left:0;height:100vh;overflow:auto;background:#fff;" +
		(opts.modalFluid === true
			? `width:90vw;max-width:${opts.modalWidth}px;`
			: `width:${opts.modalWidth}px;`);
	document.body.appendChild(modal);
	const holder = modal.createDiv({ cls: "setting-item handwriting-fold-order-row" });

	if (opts.realSettings) {
		const plugin = Object.create(HandwritingPlugin.prototype);
		plugin.manifest = { version: "1.4.16" };
		plugin.app = {};
		plugin.settings = { stripFoldOrder: saved, toolbarBlocks: savedBlocks, toolbarCorner: opts.corner ?? "top-right" };
		plugin.persistSettings = async () => {
			saved = [...plugin.settings.stripFoldOrder];
			savedBlocks = structuredClone(plugin.settings.toolbarBlocks);
		};
		const tab = Object.create(HandwritingSettingTab.prototype);
		tab.plugin = plugin;
		const groups = tab.getSettingDefinitions();
		const find = (items: any[]): any => items.flatMap(item => item.items ? find(item.items) : [item]);
		const definitions = find(groups);
		const definition = definitions.find((item: any) => item.name === "Toolbar buttons");
		holder.createDiv({ cls: "setting-item-info", text: definition.desc });
		const controlEl = holder.createDiv({ cls: "setting-item-control" });
		definition.render({ settingEl: holder, controlEl });
		control = tab.foldOrder;
		modal.dataset.separateRecognitionToggle = String(definitions.some((item: any) => item.control?.key === "recognitionStripButtons"));
	} else control = new FoldOrderControl(holder, {
		order: () => saved,
		blocks: () => savedBlocks,
		apply: (blocks, order) => {
			if (order) setStripFoldOrder((saved = [...order]));
			savedBlocks = structuredClone(blocks);
			setToolbarBlocks(savedBlocks);
		},
		corner: () => opts.corner ?? "top-right",
		previewHost: fakeHost(),
	});
	root = document.querySelector<HTMLElement>(".handwriting-fold-order");
	if (!root) throw new Error("the control built no root");
}

function stripParentWidth(): number | null {
	for (const strip of Array.from(document.querySelectorAll(".handwriting-mobile-tools"))) {
		if (strip.closest(".handwriting-fold-order")) continue;
		const parent = strip.parentElement;
		if (parent && parent.clientWidth > 0) return parent.clientWidth;
	}
	return null;
}

function foldProbe(): FoldProbe {
	if (!root) throw new Error("no control has been built");
	const bar = root.querySelector(".handwriting-blocks-bar");
	const cap = root.querySelector(".handwriting-blocks-caption");
	const pane = root.querySelector<HTMLElement>(".handwriting-blocks-measure");
	if (!bar || !cap || !pane) throw new Error("the control is missing a part");
	const behind = root.querySelector(".handwriting-blocks-zone.is-behind");
	const buttons = [
		...Array.from(bar.querySelectorAll<HTMLElement>("button.handwriting-blocks-block")),
		...Array.from(behind?.querySelectorAll<HTMLElement>("button.handwriting-blocks-block") ?? []),
	];
	if (!buttons.length) throw new Error("no movable toolbar buttons");
	const name = (el: HTMLElement) => el.querySelector(".handwriting-blocks-name")!.textContent!;
	const arrow = (el: HTMLElement) => behind !== null && el.parentElement === behind && el.offsetWidth > 0;
	const editor =
		document.querySelector(".workspace-leaf.mod-active .cm-editor") ??
		document.querySelector(".cm-editor");
	const editorPane = editor?.parentElement ?? null;
	const wsRoot = document.querySelector(".workspace-split.mod-root");
	const secondRow = pane.querySelector(".handwriting-mobile-tools-more");
	const stripEl = pane.querySelector<HTMLElement>(".handwriting-mobile-tools");
	const names = (from: Element | null): string[] =>
		from
			? Array.from(from.querySelectorAll<HTMLElement>(":scope > button")).map(
					(el) => el.dataset.tipLabel ?? el.getAttribute("aria-label") ?? "?"
				)
			: [];
	return {
		winInnerWidth: window.innerWidth,
		detected: detectStripWidth(document, window),
		branchStripParent: stripParentWidth(),
		branchEditorPane: editorPane ? editorPane.clientWidth : null,
		branchWorkspaceRoot: wsRoot ? wsRoot.clientWidth : null,
		bar: buttons.map(name),
		arrows: buttons.filter(arrow).map(name),
		spoken: buttons
			.filter((el) => {
				const by = el.getAttribute("aria-labelledby");
				const said = (by ? document.getElementById(by)?.textContent : null) ?? el.getAttribute("aria-label");
				return said?.includes("behind More") === true;
			})
			.map(name),
		controlRootWidth: root.clientWidth,
		paneStyleWidth: pane.style.width,
		paneClientWidth: pane.clientWidth,
		caption: cap.textContent ?? "",
		previewSecondRow: names(secondRow),
		previewFirstRow: names(stripEl?.querySelector(".handwriting-mobile-tools-face") ?? null),
		stripOffsetWidth: stripEl ? stripEl.offsetWidth : 0,
		stripAvailable: stripEl
			? pane.clientWidth - 16 - (stripEl.offsetWidth - stripEl.clientWidth)
			: 0,
	};
}

function blockBoxes() {
	if (!root) throw new Error("no control has been built");
	const row = root.closest(".handwriting-fold-order-row")!;
	const card = root.querySelector(".handwriting-blocks-card")!;
	const bar = card.querySelector(".handwriting-blocks-bar")!;
	const tray = card.querySelector(".handwriting-blocks-zone.is-tray")!;
	const more = card.querySelector(".handwriting-blocks-tray-head")!;
	const behind = card.querySelector(".handwriting-blocks-zone.is-behind");
	const box = (el: Element, content = false) => {
		const r = el.getBoundingClientRect();
		const s = getComputedStyle(el);
		const inset = (side: "Left" | "Right" | "Top" | "Bottom") => content
			? parseFloat(s[`border${side}Width`]) + parseFloat(s[`padding${side}`]) : 0;
		return {
			left: r.left + inset("Left"), right: r.right - inset("Right"),
			top: r.top + inset("Top"), bottom: r.bottom - inset("Bottom"),
			width: r.width - inset("Left") - inset("Right"), height: r.height - inset("Top") - inset("Bottom"),
		};
	};
	return {
		row: box(row), rowIn: box(row, true), card: box(card), cardIn: box(card, true),
		bar: box(bar), barIn: box(bar, true), tray: box(tray), more: box(more),
		buttons: Array.from(bar.querySelectorAll(".handwriting-blocks-block"), (el) => box(el)),
		behind: behind && behind.childElementCount > 0 ? box(behind) : null,
		behindButtons: Array.from(behind?.children ?? [], (el) => box(el)),
		trayButtons: Array.from(tray.querySelectorAll(".handwriting-blocks-block"), (el) => box(el)),
		rowScroll: row.scrollWidth, rowClient: row.clientWidth,
		pageScroll: document.documentElement.scrollWidth, pageClient: document.documentElement.clientWidth,
	};
}

export type RowWidthProbe = ReturnType<typeof blockBoxes>;

function pickUpWidth(): { idle: number; dragging: number } {
	if (!root) throw new Error("no control has been built");
	const buttons = Array.from(root.querySelectorAll<HTMLElement>("button.handwriting-blocks-block"));
	if (!buttons.length) throw new Error("no movable buttons");
	let worst = { idle: 0, dragging: 0 };
	for (const button of buttons) {
		const zone = button.parentElement!;
		const boxes = [zone, zone.parentElement!];
		const widths = () => boxes.map((el) => el.getBoundingClientRect().width);
		const rest = widths();
		if (rest.some((w) => w <= 0)) throw new Error("a drag target has no width");
		const r = button.getBoundingClientRect();
		const at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
		const pointer = (type: string, dy: number) =>
			new PointerEvent(type, { pointerId: 92, pointerType: "mouse", button: 0, bubbles: true, cancelable: true, clientX: at.clientX, clientY: at.clientY + dy });
		button.dispatchEvent(pointer("pointerdown", 0));
		document.dispatchEvent(pointer("pointermove", 5));
		if (!button.classList.contains("is-dragging")) throw new Error("the press did not lift the block");
		const lifted = widths();
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		for (const [i, idle] of rest.entries()) {
			const dragging = lifted[i]!;
			if (Math.abs(dragging - idle) >= Math.abs(worst.dragging - worst.idle)) worst = { idle, dragging };
		}
	}
	return worst;
}

export interface HiddenBoxProbe {
	moreNeeded: boolean;
	moreOpen: boolean;
	chevronAsIs: number;
	chevronForced: number;
	secondRowAsIs: number[];
	secondRowForced: number[];
}

function hiddenBoxes(): HiddenBoxProbe {
	if (!root) throw new Error("no control has been built");
	const strip = root.querySelector<HTMLElement>(
		".handwriting-blocks-measure .handwriting-mobile-tools"
	);
	const chevron = root.querySelector<HTMLElement>(
		".handwriting-blocks-measure .handwriting-tools-more"
	);
	const second = root.querySelector<HTMLElement>(
		".handwriting-blocks-measure .handwriting-mobile-tools-more"
	);
	if (!strip || !chevron || !second) throw new Error("the preview strip is missing a part");
	const kids = (): HTMLElement[] => Array.from(second.querySelectorAll<HTMLElement>(":scope > *"));
	const moreNeeded = strip.classList.contains("is-more-needed");
	const moreOpen = strip.classList.contains("is-more-open");
	const chevronAsIs = chevron.offsetWidth;
	const secondRowAsIs = kids().map((el) => el.offsetWidth);
	strip.classList.add("is-more-needed", "is-more-open");
	const chevronForced = chevron.offsetWidth;
	const secondRowForced = kids().map((el) => el.offsetWidth);
	strip.classList.toggle("is-more-needed", moreNeeded);
	strip.classList.toggle("is-more-open", moreOpen);
	return { moreNeeded, moreOpen, chevronAsIs, chevronForced, secondRowAsIs, secondRowForced };
}

export interface ReflowProbe {
	callbacks: number;
	ms: number;
	loops: number;
}

let counter: ReflowProbe = { callbacks: 0, ms: 0, loops: 0 };
let armed = false;

function armReflowCounter(): void {
	counter = { callbacks: 0, ms: 0, loops: 0 };
	if (armed) return;
	armed = true;
	const Native = window.ResizeObserver;
	class Counting extends Native {
		constructor(cb: ResizeObserverCallback) {
			super((entries, self) => {
				const t0 = performance.now();
				try {
					cb(entries, self);
				} finally {
					counter.callbacks += 1;
					counter.ms += performance.now() - t0;
				}
			});
		}
	}
	window.ResizeObserver = Counting as unknown as typeof ResizeObserver;
	window.addEventListener("error", (ev) => {
		if (String(ev.message).includes("ResizeObserver loop")) counter.loops += 1;
	});
}

function readReflowCounter(): ReflowProbe {
	return { ...counter };
}

function resetReflowCounter(): void {
	counter = { callbacks: 0, ms: 0, loops: 0 };
}

function destroyFoldOrder(): void {
	onStripFoldOrderChange(null);
	control?.destroy();
	control = null;
	editorStrip?.destroy();
	editorStrip = null;
	sideStrip?.destroy();
	sideStrip = null;
	root = null;
}

declare global {
	interface Window {
		__fold: {
			buildFoldOrder: typeof buildFoldOrder;
			foldProbe: typeof foldProbe;
			rowWidths: typeof blockBoxes;
			pickUpWidth: typeof pickUpWidth;
			hiddenBoxes: typeof hiddenBoxes;
			destroyFoldOrder: typeof destroyFoldOrder;
			armReflowCounter: typeof armReflowCounter;
			readReflowCounter: typeof readReflowCounter;
			resetReflowCounter: typeof resetReflowCounter;
			savedOrder: () => string[];
			savedBlocks: () => ToolbarBlocks | null;
		};
	}
}

window.__fold = {
	savedOrder: () => [...saved],
	savedBlocks: () => structuredClone(savedBlocks),
	buildFoldOrder,
	foldProbe,
	rowWidths: blockBoxes,
	pickUpWidth,
	hiddenBoxes,
	destroyFoldOrder,
	armReflowCounter,
	readReflowCounter,
	resetReflowCounter,
};
