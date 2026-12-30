import { history, historyKeymap, isolateHistory, redoDepth, undoDepth } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { Platform, editorInfoField, editorLivePreviewField } from "obsidian";
import { blockEmbedExtension, placeDraft, type BlockEmbedHost } from "../../src/blocks/BlockEmbedExtension";
import { blockHitFor } from "../../src/blocks/BlockHits";
import { bindBlockPermission, liveBlockPage, setBlockSaves } from "../../src/blocks/BlockInkSession";
import { measureBlockSize } from "../../src/blocks/BlockInsert";
import { newBlockPage } from "../../src/blocks/BlockMake";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { inkEffect } from "../../src/inline/InkHistory";
import { inkOverlayExtension, inlineInk, overlayForPath, setInlineTool, setRegularNoteZoomEnabled, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();

const PATH = "notes/block-undo.md";
const BLOCK = "11111111-2222-3333-4444-555555555555.block1";
const errors: string[] = [];
window.addEventListener("error", (e) => {
	if (!String(e.message).includes("ResizeObserver loop")) errors.push(String(e.message));
});
const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
const settle = async (n = 24): Promise<void> => {
	for (let i = 0; i < n; i++) await frame();
};

let view: EditorView;
let other: EditorView | null = null;
let place = 0;
let tops: number[] = [];
let lines: (number | null)[] = [];
let otherTops: number[] = [];
let watching = false;

function lineOver(): number | null {
	const at = view.domAtPos(place - 1).node, line = (at.nodeType === 1 ? (at as Element) : at.parentElement)?.closest(".cm-line");
	return line?.isConnected ? line.getBoundingClientRect().top : null;
}

export interface UndoLook {
	line: number | null;
	scrollTop: number;
	otherTop: number | null;
	zoom: number;
	pane: { top: number; bottom: number };
	block: { left: number; top: number; bottom: number } | null;
	row: { top: number; bottom: number } | null;
	strokes: number;
	noteStrokes: number;
	depth: { undo: number; redo: number };
	focused: boolean;
	errors: string[];
}

function look(): UndoLook {
	const s = view.scrollDOM, pane = s.getBoundingClientRect(), unit = pane.width / s.offsetWidth, r = blockHitFor(view, BLOCK)?.wrap.getBoundingClientRect(), row = view.coordsAtPos(place, 1);
	return {
		line: lineOver(),
		scrollTop: view.scrollDOM.scrollTop,
		otherTop: other && other.scrollDOM.scrollTop,
		zoom: overlayForPath(PATH)!.pinchScaleNow,
		pane: { top: pane.top + s.clientTop * unit, bottom: pane.top + (s.clientTop + s.clientHeight) * unit },
		block: r ? { left: r.left, top: r.top, bottom: r.bottom } : null,
		row: row && { top: row.top, bottom: row.bottom },
		strokes: liveBlockPage(BLOCK)?.strokes.length ?? 0,
		noteStrokes: inlineInk.strokes(PATH).length,
		depth: { undo: undoDepth(view.state), redo: redoDepth(view.state) },
		focused: document.activeElement === view.contentDOM,
		errors: errors.slice(),
	};
}

function open(): EditorView {
	const leaf = document.body.appendChild(document.createElement("div"));
	leaf.className = "workspace-leaf-content";
	leaf.setAttribute("data-type", "markdown");
	const content = leaf.appendChild(document.createElement("div"));
	content.className = "view-content";
	const pane = content.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view cm-s-obsidian mod-cm6 is-live-preview is-readable-line-width";
	pane.style.cssText = "position:relative;width:900px;height:600px;overflow:hidden";
	const host = {
		noteFor: () => PATH,
		resolveSvg: () => null,
		stat: async () => null,
		read: async () => "",
		loadBlock: async () => null,
		rowPx: (v: EditorView) => Number.parseFloat(getComputedStyle(v.contentDOM).lineHeight) || v.defaultLineHeight,
		guideColor: () => "#999999",
		infiniteCanvas: () => overlayForPath(PATH)?.canvasMode === true,
		fontZoom: () => overlayForPath(PATH)?.fontZoom ?? 1,
		places: { read: () => ({ places: [], twice: [], unplaced: [] }), watch: () => () => {}, set: () => {}, move: () => {}, takeOut: () => {}, picture: () => null, ownPicture: async () => null, remove: async () => false },
	} as unknown as BlockEmbedHost;
	const made = new EditorView({
		parent: pane,
		state: EditorState.create({
			doc: Array.from({ length: 200 }, (_, i) => `line ${i + 1} of a long note`).join("\n"),
			extensions: [
				EditorView.lineWrapping,
				history(),
				keymap.of(historyKeymap),
				(editorInfoField as unknown as { init(f: () => unknown): never }).init(() => ({ app: { commands: { executeCommandById: () => false }, vault: { getConfig: () => undefined } }, file: { path: PATH }, editor: {} })),
				editorLivePreviewField as never,
				blockEmbedExtension(host),
				inkOverlayExtension(),
				EditorView.exceptionSink.of((e) => void errors.push(String(e))),
				EditorView.theme({ "&": { width: "100%", height: "600px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: "16px", lineHeight: "1.5" } }),
			],
		}),
	});
	const sizer = document.createElement("div");
	sizer.className = "cm-sizer";
	const container = sizer.appendChild(document.createElement("div"));
	container.className = "cm-contentContainer";
	made.contentDOM.parentElement!.insertBefore(sizer, made.contentDOM);
	container.appendChild(made.contentDOM);
	return made;
}

const api = {
	look,
	async mount(o: { infinite: boolean; zoom: number; line: number; ink?: boolean; two?: boolean }): Promise<UndoLook> {
		setPenInk(true);
		setInlineTool("pen");
		setScrollExpansionEnabled(o.infinite);
		setRegularNoteZoomEnabled(true);
		bindBlockPermission(() => true);
		setBlockSaves({ schedule: () => {} });
		inlineInk.attachHost({ readPageId: () => "block-undo", claimId: async () => ({ pageId: "block-undo" }), loadSidecar: async () => null, scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} } as never);
		document.body.style.display = "flex";
		view = open();
		if (o.two) other = open();
		for (let i = 0; i < 60 && !overlayForPath(PATH); i++) await frame();
		await settle();
		if (o.zoom !== 1 && !overlayForPath(PATH)!.zoomNoteBy(o.zoom)) throw new Error("zoom refused");
		await settle();
		place = view.state.doc.line(o.line).from;
		view.dispatch({ effects: EditorView.scrollIntoView(place, { y: "center" }) });
		await settle();
		const page = newBlockPage(BLOCK, measureBlockSize(view, inlineInk.fontRefPx(PATH)));
		const points = [{ x: 20, y: 30, pressure: 0.5, t: 0 }, { x: 80, y: 34, pressure: 0.5, t: 8 }];
		const line: InkStroke = { id: "top", tool: "pen", color: "#222222", width: 2, points, bbox: computeBBox(points, 2), createdAt: 1 };
		view.dispatch({
			effects: [...(o.ink ? [inkEffect.of({ type: "add", path: PATH, strokes: [line] })] : []), placeDraft.of({ pageId: BLOCK, from: place, page, draft: true })],
			annotations: isolateHistory.of("full"),
		});
		other?.dispatch({ effects: placeDraft.of({ pageId: BLOCK, from: place, page, draft: true }), annotations: Transaction.addToHistory.of(false) });
		await settle();
		return look();
	},
	async putBlock(edge: "top" | "bottom", y: number): Promise<UndoLook> {
		for (let i = 0; i < 4; i++) {
			const now = look();
			view.scrollDOM.scrollTop += (now.block![edge] - now.pane.top - y) / now.zoom;
			await settle(8);
		}
		return look();
	},
	async scrollTo(top: number): Promise<UndoLook> {
		view.scrollDOM.scrollTop = top;
		await settle();
		return look();
	},
	focus: () => view.focus(),
	async scrollOther(top: number): Promise<UndoLook> {
		other!.scrollDOM.scrollTop = top;
		await settle();
		return look();
	},
	watch(): void {
		tops = [];
		lines = [];
		otherTops = [];
		watching = true;
		const each = (): void => {
			if (!watching) return;
			tops.push(view.scrollDOM.scrollTop);
			lines.push(lineOver());
			if (other) otherTops.push(other.scrollDOM.scrollTop);
			requestAnimationFrame(each);
		};
		requestAnimationFrame(each);
	},
	async seen(): Promise<{ tops: number[]; lines: (number | null)[]; otherTops: number[]; look: UndoLook }> {
		await settle(40);
		watching = false;
		return { tops, lines, otherTops, look: look() };
	},
	settled: async () => {
		await settle();
		return look();
	},
};
export type BlockUndoApi = typeof api;
(window as unknown as { blockUndo: BlockUndoApi }).blockUndo = api;
