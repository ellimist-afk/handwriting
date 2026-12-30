import { MobileTools, setToolbarBlocks, type MobileToolsHost } from "../../src/inline/MobileTools";
import { markPenHardwareSeen, setPenToolsMode } from "../../src/inline/PenToolsMode";
import { PEN_COLORS } from "../../src/ink/InkColor";
import { installObsidianDom } from "./obsidianDom";

const INSERT = "handwriting:insert-block";

export interface InsertBlockBuild {
	width: number;
	height: number;
	arrangement: "placed" | "unset";
	can: "yes" | "no" | "absent";
	supported?: string[];
	touch?: boolean;
}

export interface InsertBlockProbe {
	built: string[];
	button: {
		centre: { x: number; y: number };
		width: number;
		height: number;
		label: string | null;
		shown: boolean;
		inPane: boolean;
		takesTap: boolean;
		dimmed: boolean;
		onFirstRow: boolean;
	} | null;
	ran: string[];
	focusAsks: boolean[];
	focus: string;
	editorFocusEvents: number;
}

let strip: MobileTools | null = null;
let pane: HTMLElement | null = null;
let editor: HTMLElement | null = null;
let ran: string[] = [];
let focusAsks: boolean[] = [];
let editorFocusEvents = 0;

function host(opts: InsertBlockBuild): MobileToolsHost {
	const base: MobileToolsHost = {
		exec: (id) => void ran.push(id),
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
		setEditorFocus: (focused) => void focusAsks.push(focused),
		penInksHere: () => true,
		hasTouch: () => opts.touch === true,
	};
	if (opts.can === "absent") return base;
	return { ...base, canInsertBlock: () => opts.can === "yes" } as MobileToolsHost;
}

const frames = (): Promise<void> =>
	new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

function build(opts: InsertBlockBuild): void {
	strip?.destroy();
	strip = null;
	installObsidianDom();
	document.body.innerHTML = "";
	document.body.className = "";
	ran = [];
	focusAsks = [];
	editorFocusEvents = 0;
	markPenHardwareSeen();
	setPenToolsMode("show");
	const placed = {
		middle: ["handwriting:inline-tool-space", "handwriting:delete-selected-ink", "handwriting:copy-selected-ink", "handwriting:paste-ink", "editor:undo", "editor:redo", INSERT],
		end: ["handwriting:inline-tool-pan", "handwriting:pen-ink-toggle"],
	};
	setToolbarBlocks(opts.arrangement === "unset" ? null : placed);
	pane = document.createElement("div");
	pane.style.cssText = `position:relative;width:${opts.width}px;height:${opts.height}px;`;
	document.body.appendChild(pane);
	editor = document.createElement("div");
	editor.className = "stand-in-editor";
	editor.contentEditable = "true";
	editor.textContent = "The note";
	editor.style.cssText = "position:absolute;left:0;right:0;top:120px;bottom:0;";
	editor.addEventListener("focus", () => void editorFocusEvents++);
	pane.appendChild(editor);
	strip = new MobileTools(pane, host(opts), opts.supported ? { supportedCommands: new Set(opts.supported) } : {});
	strip.setCollapsed(false);
	strip.setCorner("top-right");
}

function focusName(): string {
	const at = document.activeElement;
	if (at === null || at === document.body) return "none";
	if (at === editor) return "editor";
	return `${at.tagName.toLowerCase()}.${at.className}`;
}

async function measure(): Promise<InsertBlockProbe> {
	await frames();
	if (!pane || !strip) throw new Error("nothing was built");
	strip.refreshNow();
	const face = pane.querySelector<HTMLElement>(":scope > .handwriting-mobile-tools > .handwriting-mobile-tools-face");
	if (!face) throw new Error("no toolbar was built");
	const paneBox = pane.getBoundingClientRect();
	const el = strip.buttons.find(({ spec }) => spec.commandId === INSERT)?.el ?? null;
	let button: InsertBlockProbe["button"] = null;
	if (el) {
		const r = el.getBoundingClientRect();
		const centre = { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
		const shown = el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
		const hit = shown ? document.elementFromPoint(centre.x, centre.y) : null;
		button = {
			centre,
			width: r.width,
			height: r.height,
			label: el.getAttribute("aria-label") ?? el.dataset.tipLabel ?? null,
			shown,
			inPane: r.left >= paneBox.left - 0.5 && r.right <= paneBox.right + 0.5 && r.top >= paneBox.top - 0.5 && r.bottom <= paneBox.bottom + 0.5,
			takesTap: hit !== null && el.contains(hit),
			dimmed: el.classList.contains("is-disabled"),
			onFirstRow: el.parentElement === face,
		};
	}
	return {
		built: strip.buttons.map(({ spec }) => spec.commandId),
		button,
		ran: [...ran],
		focusAsks: [...focusAsks],
		focus: focusName(),
		editorFocusEvents,
	};
}

function focusEditor(): void {
	editor?.focus();
}

declare global {
	interface Window {
		__insert: { build: typeof build; measure: typeof measure; focusEditor: typeof focusEditor };
	}
}

window.__insert = { build, measure, focusEditor };
