import * as tools from "../../src/inline/MobileTools";
import { MobileTools, normalizeFoldOrder, setStripFoldOrder, type MobileToolsHost } from "../../src/inline/MobileTools";
import { markPenHardwareSeen, resetPenToolsForTest, setPenToolsMode } from "../../src/inline/PenToolsMode";
import { PEN_COLORS } from "../../src/ink/InkColor";
import type { ToolbarCorner } from "../../src/inline/ToolbarCorner";
import { installObsidianDom } from "./obsidianDom";

const LETTER: Record<string, string> = {
	"handwriting:inline-tool-pen": "p",
	"handwriting:inline-tool-highlighter": "h",
	"handwriting:inline-tool-eraser": "e",
	"handwriting:inline-tool-lasso": "l",
	"handwriting:inline-tool-space": "S",
	"handwriting:inline-tool-pan": "P",
	"handwriting:pen-ink-toggle": "K",
	"handwriting:pen-only-toggle": "T",
	"handwriting:delete-selected-ink": "D",
	"handwriting:copy-selected-ink": "C",
	"handwriting:paste-ink": "V",
	"editor:undo": "U",
	"editor:redo": "R",
};

export interface NotArrangedCase {
	pen: boolean;
	touch: boolean;
	fold: string;
	corner: ToolbarCorner;
	width: number;
	height: number;
}

const host = (touch: boolean): MobileToolsHost => ({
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
	hasTouch: () => touch,
});

let strip: MobileTools | null = null;

const frames = (): Promise<void> =>
	new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

async function read(c: NotArrangedCase): Promise<string> {
	strip?.destroy();
	strip = null;
	installObsidianDom();
	document.body.innerHTML = "";
	document.body.className = "";
	resetPenToolsForTest();
	if (c.pen) markPenHardwareSeen();
	setPenToolsMode("show");
	const ids = Object.keys(LETTER);
	setStripFoldOrder(normalizeFoldOrder([...c.fold].map((letter) => ids.find((id) => LETTER[id] === letter) ?? "")));
	(tools as unknown as { setToolbarBlocks?: (blocks: null) => void }).setToolbarBlocks?.(null);
	const pane = document.createElement("div");
	pane.style.cssText = `position:relative;width:${c.width}px;height:${c.height}px;`;
	document.body.appendChild(pane);
	strip = new MobileTools(pane, host(c.touch));
	strip.setCollapsed(false);
	strip.setCorner(c.corner);
	await frames();
	const face = pane.querySelector<HTMLElement>(".handwriting-mobile-tools-face");
	const more = pane.querySelector<HTMLElement>(".handwriting-mobile-tools-more");
	if (!face || !more) throw new Error("no strip was built");
	const letterOf = new Map(strip.buttons.map(({ el, spec }) => [el as Element, LETTER[spec.commandId] ?? "?"]));
	const word = (els: Element[]): string => els.map((el) => letterOf.get(el) ?? "").join("");
	return `${word([...face.children].filter((el) => el !== more))}/${word([...more.children])}`;
}

declare global {
	interface Window {
		__notArranged: { read: typeof read };
	}
}

window.__notArranged = { read };
