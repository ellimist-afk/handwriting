import type { BoardUndoHost } from "./BoardInkHistory";
import type { BoardRect } from "./BoardBandFit";
import { isBoardPath } from "./BoardId";

export interface BoardElement {
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
	appendChild<T>(child: T): T;
}

export interface BoardLike extends BoardUndoHost {
	canvasEl: BoardElement;
	wrapperEl: BoardElement;
	x: number;
	y: number;
	zoom: number;
	scale: number;
	posFromClient(p: { x: number; y: number }): { x: number; y: number };
}

export interface BoardCamera {
	x: number;
	y: number;
	zoom: number;
	scale: number;
}

const isElement = (v: unknown): v is BoardElement =>
	!!v && typeof (v as BoardElement).getBoundingClientRect === "function" && typeof (v as BoardElement).appendChild === "function";

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function boardOf(view: unknown): BoardLike | null {
	const v = view as { getViewType?: () => unknown; canvas?: unknown } | null | undefined;
	if (!v || typeof v.getViewType !== "function") return null;
	let type: unknown;
	try {
		type = v.getViewType();
	} catch {
		return null;
	}
	if (type !== "canvas") return null;
	const c = v.canvas as Partial<BoardLike> | null | undefined;
	if (!c || typeof c !== "object") return null;
	if (!isElement(c.canvasEl) || !isElement(c.wrapperEl)) return null;
	if (!isNum(c.x) || !isNum(c.y) || !isNum(c.zoom) || !isNum(c.scale) || c.scale <= 0) return null;
	if (typeof c.posFromClient !== "function" || typeof c.undo !== "function" || typeof c.redo !== "function") return null;
	return c as BoardLike;
}

export function boardPathOf(view: unknown): string | null {
	const path = (view as { file?: { path?: unknown } | null } | null | undefined)?.file?.path;
	return typeof path === "string" && isBoardPath(path) ? path : null;
}

interface CanvasItem {
	isEditing?: unknown;
	nodeEl: { contains(n: unknown): boolean };
}

interface CanvasSelection {
	nodes: Map<string, CanvasItem>;
	selection: Set<CanvasItem>;
	nodeInteractionLayer?: { target: CanvasItem | null; interactionEl: { contains(n: unknown): boolean } };
	menu?: { selection?: { selectionEl?: unknown } };
	selectOnly(item: CanvasItem): void;
	deselectAll(): void;
}

export function cardOpen(board: BoardLike): boolean | null {
	try {
		return [...(board as unknown as CanvasSelection).selection].some((item) => item.isEditing === true);
	} catch {
		return null;
	}
}

export function closeOpenCard(board: BoardLike): void {
	try {
		if (cardOpen(board)) (board as unknown as Partial<CanvasSelection>).deselectAll?.();
	} catch {
		/* empty */
	}
}

export function tapBoard(board: BoardLike, target: unknown): boolean {
	const canvas = board as unknown as CanvasSelection;
	try {
		const { nodes, selection, nodeInteractionLayer: layer } = canvas;
		const card = layer?.interactionEl.contains(target) ? layer.target : [...nodes.values()].find((n) => n.nodeEl.contains(target));
		const bare = target === board.wrapperEl || target === canvas.menu?.selection?.selectionEl;
		if (card ? selection.size === 1 && selection.has(card) : !bare || selection.size === 0) return false;
		if (card) canvas.selectOnly(card);
		else canvas.deselectAll();
		return true;
	} catch {
		return false;
	}
}

export function boardCamera(board: BoardLike): BoardCamera | null {
	const { x, y, zoom, scale } = board;
	return isNum(x) && isNum(y) && isNum(zoom) && isNum(scale) && scale > 0 ? { x, y, zoom, scale } : null;
}

type FrameRect = ReturnType<BoardElement["getBoundingClientRect"]>;

export function boardViewRect(board: BoardLike): BoardRect | null {
	let r: FrameRect;
	try {
		r = board.wrapperEl.getBoundingClientRect();
	} catch {
		return null;
	}
	return viewThrough(board, r);
}

function viewThrough(board: BoardLike, r: FrameRect): BoardRect | null {
	let a: { x: number; y: number };
	let b: { x: number; y: number };
	try {
		a = board.posFromClient({ x: r.left, y: r.top });
		b = board.posFromClient({ x: r.right, y: r.bottom });
	} catch {
		return null;
	}
	if (!a || !b || !isNum(a.x) || !isNum(a.y) || !isNum(b.x) || !isNum(b.y)) return null;
	if (!(b.x > a.x && b.y > a.y)) return null;
	return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
}

export function boardFrameKey(board: BoardLike): string {
	let r: FrameRect;
	try {
		r = board.wrapperEl.getBoundingClientRect();
	} catch {
		return "unread";
	}
	return `${r.width}x${r.height},${viewThrough(board, r) ? "reads" : "hidden"}`;
}
