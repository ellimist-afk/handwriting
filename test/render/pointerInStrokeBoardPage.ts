import { BoardControllers } from "../../src/board/BoardController";
import { BoardStore } from "../../src/board/BoardStore";
import { boardHead, boardNib, boardStyle, boardWet } from "../../src/board/BoardTools";
import { PalmGate } from "../../src/input/PalmGate";
import { getEraserRadiusPx, getEraserWholeStrokes } from "../../src/inline/InkOverlay";
import { installObsidianDom } from "./obsidianDom";

installObsidianDom();
const PATH = "Pointer board.canvas";
const div = (parent: HTMLElement, cls: string, css = ""): HTMLElement => {
	const el = parent.appendChild(document.createElement("div"));
	el.className = cls;
	el.style.cssText = css;
	return el;
};

async function mountBoard(): Promise<boolean> {
	const containerEl = div(document.body, "workspace-leaf-content", "position:absolute;left:0;top:0;width:1000px;height:700px");
	containerEl.dataset.type = "canvas";
	const contentEl = div(containerEl, "view-content", "position:relative;width:100%;height:100%");
	const wrapperEl = div(contentEl, "canvas-wrapper", "position:absolute;inset:0;overflow:hidden;touch-action:none");
	const canvasEl = div(wrapperEl, "canvas", "position:absolute;left:0;top:0;transform-origin:0 0;transform:translate(500px,350px)");
	const card = div(canvasEl, "canvas-node", "position:absolute;left:-450px;top:-250px;width:900px;height:500px");
	div(card, "canvas-node-container", "width:100%;height:100%").textContent = "Photosynthesis ".repeat(200);
	const canvas = {
		canvasEl, wrapperEl, x: 0, y: 0, zoom: 0, scale: 1,
		posFromClient: (p: { x: number; y: number }) => ({ x: p.x - 500, y: p.y - 350 }),
		history: { data: [{ n: 0 }], current: 0, push: () => {}, replace: () => {} },
		undo: () => {}, redo: () => {}, requestPushHistory: { run: () => {} },
		nodes: new Map(), selection: new Set(),
	};
	const owners = {};
	let n = 0;
	const store = new BoardStore({
		owners: () => owners, saveOwners: () => {}, newId: () => `id${++n}.board`, load: async () => null, schedule: () => {}, saveNow: async () => {},
		landed: () => true, remove: async () => true, exists: () => true,
		setTimer: (fn: () => void, ms: number) => window.setTimeout(fn, ms), clearTimer: (h: number) => window.clearTimeout(h), notice: () => {},
	} as never);
	const palm = new PalmGate();
	const boards = new BoardControllers({
		store, dpr: () => window.devicePixelRatio || 1, makeLayer: () => createDiv(), makeCanvas: () => document.createElement("canvas"),
		wet: boardWet, head: boardHead, nib: boardNib, style: boardStyle,
		eraserRadiusPx: () => getEraserRadiusPx(), eraseWholeStrokes: () => getEraserWholeStrokes(), palm: () => palm,
		keys: () => ({ activateBoard: () => {}, focusedEditor: () => null }),
		frame: (fn: () => void) => requestAnimationFrame(() => fn()), cancelFrame: (h: number) => cancelAnimationFrame(h),
		now: () => performance.now(), tools: () => null,
	} as never);
	const leaf = { view: { getViewType: () => "canvas", file: { path: PATH }, canvas, containerEl, contentEl } };
	boards.sync([leaf] as never);
	for (let i = 0; i < 60 && boards.forLeaf(leaf as never)?.attachedPath !== PATH; i++) await new Promise<void>((r) => requestAnimationFrame(() => r()));
	return boards.forLeaf(leaf as never)?.attachedPath === PATH;
}

(window as unknown as { pointerBoard: { mountBoard: typeof mountBoard } }).pointerBoard = { mountBoard };
