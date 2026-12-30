import { themeColours, type ChromeColours } from "../inline/AttachDecoration";
import { hideAttachTip, rewordAttachTip, showAttachTip } from "../inline/AttachTip";
import type { CardAttachment } from "../inline/InkAttachments";
import { SELECTION_COLOR } from "../inline/InkOverlayLassoSpace";
import { ATTACH_BUTTON_DRAW_PX, attachButtonPoint, drawAttachButton, hitAttachButton, type HandleInput } from "../inline/LassoTransform";
import type { BBox, InkStroke } from "../ink/Stroke";
import { LAYER_Z, type BandCanvas, type BoardBandHost } from "./BoardBand";
import type { BoardLike } from "./BoardProbe";

export interface SelectedCard {
	id: string;
	box: BBox;
}

export function selectedCard(board: BoardLike): SelectedCard | null {
	try {
		const sel = (board as unknown as { selection?: unknown }).selection as { size?: unknown; values?: unknown } | null | undefined;
		if (!sel || typeof sel.size !== "number" || typeof sel.values !== "function") return null;
		if (sel.size !== 1) return null;
		const item = (sel as { values(): Iterator<unknown> }).values().next().value as { id?: unknown } | null | undefined;
		const id = item?.id;
		if (typeof id !== "string") return null;
		const nodes = (board as unknown as { nodes?: { get?: unknown } | null }).nodes;
		if (!nodes || typeof nodes.get !== "function") return null;
		const n = (nodes as { get(id: string): unknown }).get(id) as { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | null | undefined;
		if (!n) return null;
		const { x, y, width, height } = n;
		if (typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || typeof height !== "number") return null;
		if (![x, y, width, height].every(Number.isFinite)) return null;
		return { id, box: { x, y, width, height } };
	} catch {
		return null;
	}
}

export function startsOn(s: InkStroke, box: BBox): boolean {
	const p = s.points[0];
	return !!p && p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height;
}

export interface CardButton {
	card: string;
	box: BBox;
	loose: string[];
	groups: string[];
}

export function cardButton(sel: SelectedCard, strokes: readonly InkStroke[], records: readonly CardAttachment[], members: (g: CardAttachment) => string[]): CardButton | null {
	const grouped = new Set(records.flatMap(members));
	const loose = strokes.filter((s) => !grouped.has(s.id) && startsOn(s, sel.box)).map((s) => s.id);
	const groups = records.filter((g) => g.target.card === sel.id && members(g).length > 0).map((g) => g.id);
	return loose.length > 0 || groups.length > 0 ? { card: sel.id, box: sel.box, loose, groups } : null;
}

function colours(board: BoardLike): ChromeColours {
	try {
		return themeColours(board.wrapperEl as unknown as Element);
	} catch {
		return themeColours(null);
	}
}

export class BoardAttachButton {
	private el: { layer: ReturnType<BoardBandHost["makeLayer"]>; canvas: BandCanvas } | null = null;
	private key = "";
	private tipBody: HTMLElement | null = null;
	shown: CardButton | null = null;

	constructor(
		private readonly board: BoardLike,
		private readonly makeLayer: BoardBandHost["makeLayer"],
		private readonly makeCanvas: () => BandCanvas,
		private readonly dpr: () => number
	) {}

	private canvas(): BandCanvas {
		if (this.el) return this.el.canvas;
		const layer = this.makeLayer();
		Object.assign(layer.style, { position: "absolute", left: "0", top: "0", width: "0", height: "0", overflow: "visible", pointerEvents: "none", zIndex: LAYER_Z });
		const c = this.makeCanvas();
		Object.assign(c.style, { position: "absolute", pointerEvents: "auto", display: "none" });
		const canvas = layer.appendChild(c);
		this.board.canvasEl.appendChild(layer);
		this.el = { layer, canvas };
		return canvas;
	}

	show(b: CardButton | null, force = false): void {
		this.shown = b;
		const scale = this.board.scale;
		if (!b || !(scale > 0) || !Number.isFinite(scale)) {
			if (this.key !== "") this.el?.canvas.setCssStyles({ display: "none" });
			this.key = "";
			this.hoverOff();
			return;
		}
		const attached = b.loose.length === 0;
		rewordAttachTip(this, attached);
		const dpr = this.dpr();
		const key = `${b.card}:${b.box.x},${b.box.y},${b.box.width},${b.box.height}:${attached}:${scale}:${dpr}`;
		if (key === this.key && !force) return;
		this.key = key;
		const p = attachButtonPoint(b.box, scale);
		const half = ATTACH_BUTTON_DRAW_PX / 2 / scale;
		const c = this.canvas();
		Object.assign(c.style, { display: "", left: `${p.x - half}px`, top: `${p.y - half}px`, width: `${2 * half}px`, height: `${2 * half}px` });
		const px = Math.max(1, Math.round(ATTACH_BUTTON_DRAW_PX * dpr));
		if (c.width !== px) c.width = px;
		if (c.height !== px) c.height = px;
		const ctx = c.getContext("2d");
		if (!ctx) return;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, px, px);
		const k = px / ATTACH_BUTTON_DRAW_PX;
		ctx.setTransform(k, 0, 0, k, 0, 0);
		const t = colours(this.board);
		drawAttachButton(ctx, b.box, { x: p.x - half, y: p.y - half, zoom: scale }, attached, { attached: SELECTION_COLOR, loose: t.muted, background: t.background });
	}

	at(x: number, y: number, input: HandleInput): boolean {
		const b = this.shown;
		if (!b) return false;
		try {
			const p = this.board.posFromClient({ x, y });
			return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && hitAttachButton(b.box, this.board.scale, p, input);
		} catch {
			return false;
		}
	}

	hover(x: number, y: number, input: HandleInput): void {
		const el = this.el;
		if (!el || !this.at(x, y, input)) {
			this.hoverOff();
			return;
		}
		let found: Partial<HTMLElement> | null | undefined;
		try {
			found = (this.board.wrapperEl as unknown as { ownerDocument?: { body?: Partial<HTMLElement> | null } | null }).ownerDocument?.body;
		} catch {
			found = null;
		}
		if (!found || typeof found.createDiv !== "function") return;
		const body = found as HTMLElement;
		if (this.tipBody && this.tipBody !== body) this.hoverOff();
		const r = el.canvas.getBoundingClientRect();
		showAttachTip(this, body, r.left, r.top, r.width, this.shown?.loose.length === 0);
		this.tipBody = body;
	}

	hoverOff(): void {
		this.tipBody = null;
		hideAttachTip(this);
	}

	destroy(): void {
		this.hoverOff();
		this.el?.layer.remove();
		this.el = null;
		this.shown = null;
		this.key = "";
	}
}
