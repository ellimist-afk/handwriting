import type { CameraState } from "../camera/coordinates";
import type { InkStroke } from "../ink/Stroke";
import type { PenSample } from "../input/PointerRouter";
import type { InkOp } from "../inline/InkHistory";
import {
	beginTransform,
	hitTransformHandle,
	stepTransform,
	transformEdits,
	transformedBox,
	transformedShape,
	widthRange,
	type HandleInput,
	type TransformGesture,
	type TransformParams,
} from "../inline/LassoTransform";
import { visualToNote } from "../inline/ZoomScale";
import type { PageData } from "../model/PageData";
import type { SelectionModel } from "../objects/SelectionModel";
import type { BlockLayout } from "./BlockEmbed";
import { followBlockContact } from "./BlockPenContact";
import { blockHitHeld, blockRect, type BlockHit, type BlockPenSurface } from "./BlockHits";
import {
	BLOCK_MOVE_MARK_SLACK,
	beginBlockContact,
	blockMoveInto,
	blockMoveShapes,
	blockPenClosed,
	blockReadRefusedNow,
	blockShapeInto,
	blockStep,
	mayWriteBlock,
	changeBlockStrokes,
	endBlockContact,
	liveBlockPage,
	moveMark,
	movedStroke,
	showBlockStrokes,
} from "./BlockInkSession";

export interface BlockBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

const LOOP_STEP_PX = 2;

const RIGHT_WALL_TOLERANCE = 1e-6;

export interface BlockHandleGrab {
	at: { x: number; y: number };
	input: HandleInput;
	backing: number;
}

function sameStep(a: TransformParams, b: TransformParams): boolean {
	return a.scale === b.scale && a.angle === b.angle && (a.shift?.x ?? 0) === (b.shift?.x ?? 0) && (a.shift?.y ?? 0) === (b.shift?.y ?? 0);
}

export function blockOffset(
	corner: { left: number; top: number },
	sample: { x: number; y: number },
	client: { clientX: number; clientY: number },
	cssScale: number
): { x: number; y: number } {
	return {
		x: sample.x - visualToNote(client.clientX - corner.left, cssScale),
		y: sample.y - visualToNote(client.clientY - corner.top, cssScale),
	};
}

export function blockRowUnits(layout: BlockLayout, surface: BlockPenSurface): number {
	const f = surface.fontZoom();
	return layout.rowPx / (Number.isFinite(f) && f > 0 ? f : 1);
}

export function blockOverlayCamera(offset: { x: number; y: number }, zoom: number): CameraState {
	return { x: -offset.x / zoom, y: -offset.y / zoom, zoom };
}

export function blockStrokesBox(strokes: readonly InkStroke[], ids: ReadonlySet<string>): BlockBox | null {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const s of strokes) {
		if (!ids.has(s.id)) continue;
		const b = s.bbox;
		x0 = Math.min(x0, b.x);
		y0 = Math.min(y0, b.y);
		x1 = Math.max(x1, b.x + b.width);
		y1 = Math.max(y1, b.y + b.height);
	}
	return x0 <= x1 && y0 <= y1 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

export class BlockLassoContact {
	private ended = false;
	readonly loop: Array<{ x: number; y: number }> = [];
	private total = { dx: 0, dy: 0 };
	private shown = false;

	private constructor(
		readonly hit: BlockHit,
		private readonly base: PageData,
		private readonly surface: BlockPenSurface,
		private readonly layout: BlockLayout,
		readonly offset: { x: number; y: number },
		readonly corner: { left: number; top: number },
		private readonly step: number,
		private readonly ids: ReadonlySet<string> | null,
		private readonly from: { x: number; y: number },
		private readonly box: BlockBox | null,
		readonly finger: boolean,
		private readonly gesture: TransformGesture | null = null,
		private readonly input: HandleInput = "pen",
		private readonly k = 0
	) {
		this.hit = followBlockContact(hit);
		beginBlockContact(hit.pageId);
	}

	get pageId(): string {
		return this.hit.pageId;
	}

	static loop(hit: BlockHit, sample: PenSample, ev: { clientX: number; clientY: number }, cssScale: number): BlockLassoContact | null {
		const surface = hit.pen;
		const layout = hit.layout();
		if (!surface || !layout || !(layout.cam.zoom > 0)) return null;
		const rect = blockRect(hit);
		const corner = { left: rect.left, top: rect.top };
		const offset = blockOffset(corner, sample, ev, cssScale);
		const step = visualToNote(LOOP_STEP_PX, cssScale) / layout.cam.zoom;
		const c = new BlockLassoContact(hit, surface.page(), surface, layout, offset, corner, step, null, { x: 0, y: 0 }, null, false);
		if (blockPenClosed(hit.pageId) || !blockHitHeld(hit) || blockReadRefusedNow(hit.pageId)) c.end();
		else c.loop.push(c.toBlock(sample));
		return c;
	}

	static grab(
		hit: BlockHit,
		sample: PenSample,
		offset: { x: number; y: number },
		cssScale: number,
		ids: ReadonlySet<string>,
		finger: boolean,
		handle?: BlockHandleGrab
	): BlockLassoContact | null {
		const surface = hit.pen;
		const layout = hit.layout();
		if (!surface || !layout || !(layout.cam.zoom > 0)) return null;
		const base = surface.page();
		const list = (liveBlockPage(hit.pageId) ?? base).strokes;
		const box = blockStrokesBox(list, ids);
		if (!box) return null;
		const rect = blockRect(hit);
		const corner = { left: rect.left, top: rect.top };
		const zoom = layout.cam.zoom;
		const from = { x: (sample.x - offset.x) / zoom, y: (sample.y - offset.y) / zoom };
		let gesture: TransformGesture | null = null;
		if (handle) {
			const at = { x: (handle.at.x - offset.x) / zoom, y: (handle.at.y - offset.y) / zoom };
			const which = hitTransformHandle(box, zoom, at, handle.input, cssScale);
			if (which) gesture = beginTransform(box, which, from, zoom, widthRange(list.filter((s) => ids.has(s.id))));
		}
		const k = handle && Number.isFinite(handle.backing) && handle.backing > 0 ? zoom * handle.backing : 0;
		const c = new BlockLassoContact(hit, base, surface, layout, offset, corner, 0, ids, from, box, finger, gesture, handle?.input, k);
		if (blockPenClosed(hit.pageId) || !blockHitHeld(hit) || blockReadRefusedNow(hit.pageId)) c.end();
		return c;
	}

	get isLoop(): boolean {
		return this.ids === null;
	}

	get isTransform(): boolean {
		return this.gesture !== null;
	}

	get holdsCopy(): boolean {
		return this.ids !== null;
	}

	get camera(): CameraState {
		return blockOverlayCamera(this.offset, this.layout.cam.zoom);
	}

	get frame(): { box: BlockBox; step?: TransformParams } | null {
		const b = this.box;
		if (!b) return null;
		if (this.gesture) return { box: b, step: this.gesture.accepted };
		return { box: { x: b.x + this.total.dx, y: b.y + this.total.dy, width: b.width, height: b.height } };
	}

	toBlock(s: { x: number; y: number }): { x: number; y: number } {
		const zoom = this.layout.cam.zoom;
		return { x: (s.x - this.offset.x) / zoom, y: (s.y - this.offset.y) / zoom };
	}

	private list(): InkStroke[] {
		return (liveBlockPage(this.pageId) ?? this.base).strokes;
	}

	move(samples: readonly PenSample[], shift = false): void {
		if (this.ended) return;
		if (this.ids === null) {
			for (const s of samples) {
				const p = this.toBlock(s);
				const last = this.loop[this.loop.length - 1];
				if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= this.step) this.loop.push(p);
			}
			return;
		}
		const last = samples[samples.length - 1];
		if (!last) return;
		const p = this.toBlock(last);
		if (this.gesture) {
			this.turn(this.gesture, p, shift);
			return;
		}
		const next = this.walled(p.x - this.from.x, p.y - this.from.y);
		if (next.dx === this.total.dx && next.dy === this.total.dy) return;
		this.total = next;
		this.shown = true;
		const ids = this.ids;
		showBlockStrokes(this.pageId, this.base, this.list().map((s) => (ids.has(s.id) ? movedStroke(s, next.dx, next.dy) : s)));
	}

	private walled(dx: number, dy: number): { dx: number; dy: number } {
		const b = this.box!;
		const width = (liveBlockPage(this.pageId) ?? this.base).blockBox?.width;
		let x = Math.max(dx, Math.min(0, -b.x));
		if (width !== undefined && Number.isFinite(width)) x = Math.min(x, Math.max(0, width - (b.x + b.width)));
		const y = Math.max(dy, Math.min(0, -b.y));
		return { dx: x, dy: y };
	}

	private turn(g: TransformGesture, p: { x: number; y: number }, shift: boolean): void {
		const was = g.accepted;
		g.accepted = this.fitted(g, p, shift, was);
		const t = g.accepted;
		if (sameStep(was, t)) return;
		this.shown = true;
		const ids = this.ids!;
		showBlockStrokes(this.pageId, this.base, this.list().map((s) => (ids.has(s.id) ? { ...s, ...transformedShape(s, t, 0) } : s)));
	}

	private fitted(g: TransformGesture, p: { x: number; y: number }, shift: boolean, was: TransformParams): TransformParams {
		const opts = { shift, input: this.input, k: this.k };
		let t = stepTransform(g, p, opts);
		const walls = this.walls(g.box);
		if (!walls) return t;
		const room = walls.right - walls.left;
		if (g.handle !== "rotate" && g.box.width > 0 && t.scale * g.box.width > room) {
			const cap = room / g.box.width;
			t = stepTransform(g, { x: g.pivot.x + cap * (g.from.x - g.pivot.x), y: g.pivot.y + cap * (g.from.y - g.pivot.y) }, opts);
		}
		t = this.rightWalled(g.box, t, walls);
		const out = transformedBox(g.box, t);
		return out.x >= walls.left - RIGHT_WALL_TOLERANCE && out.x + out.width <= walls.right + RIGHT_WALL_TOLERANCE ? t : was;
	}

	private walls(box: BlockBox): { left: number; right: number } | null {
		const width = (liveBlockPage(this.pageId) ?? this.base).blockBox?.width;
		if (width === undefined || !Number.isFinite(width)) return null;
		return { left: Math.min(0, box.x), right: Math.max(width, box.x + box.width) };
	}

	private rightWalled(box: BlockBox, t: TransformParams, walls: { left: number; right: number }): TransformParams {
		const out = transformedBox(box, t);
		const over = out.x + out.width - walls.right;
		if (!(over > RIGHT_WALL_TOLERANCE)) return t;
		const slide = Math.min(over, out.x - walls.left);
		if (!(slide > 0)) return t;
		return { ...t, shift: { x: (t.shift?.x ?? 0) - slide, y: t.shift?.y ?? 0 } };
	}

	select(model: SelectionModel): boolean {
		if (this.ended || this.ids !== null || !mayWriteBlock(this.pageId, this.hit.sourcePath)) return false;
		model.selectByLasso(this.loop, this.list(), [], () => null);
		return true;
	}

	lift(): InkOp | null {
		if (this.ended) return null;
		try {
			const step = this.commit();
			return step && blockStep(step, this.hit.sourcePath);
		} finally {
			this.end();
		}
	}

	private commit(): InkOp | null {
		if (this.ids === null) return null;
		if (this.gesture) return this.commitTransform(this.gesture.accepted);
		const { dx, dy } = this.total;
		const moving = this.list().filter((s) => this.ids!.has(s.id));
		const still = Math.abs(dx) <= BLOCK_MOVE_MARK_SLACK && Math.abs(dy) <= BLOCK_MOVE_MARK_SLACK;
		if (still || moving.length === 0) {
			if (this.shown) this.drawLive();
			return null;
		}
		const strokeIds = moving.map((s) => s.id);
		const from = moving.map(moveMark);
		const saved = changeBlockStrokes(this.pageId, (list) => blockMoveInto(list, strokeIds, dx, dy), this.base, blockRowUnits(this.layout, this.surface), undefined, this.hit.sourcePath);
		if (!saved) {
			this.drawLive();
			return null;
		}
		return { type: "move", path: this.pageId, pageId: this.pageId, strokeIds, dx, dy, from, ...blockMoveShapes(moving, dx, dy) };
	}

	private commitTransform(t: TransformParams): InkOp | null {
		const still = t.scale === 1 && t.angle === 0 && (t.shift?.x ?? 0) === 0 && (t.shift?.y ?? 0) === 0;
		const edits = still ? null : transformEdits(this.list(), [...this.ids!], t, () => 0);
		if (!edits || edits.strokeIds.length === 0) {
			if (this.shown) this.drawLive();
			return null;
		}
		const strokeIds = [...edits.strokeIds];
		const before = [...edits.before];
		const after = [...edits.after];
		const saved = changeBlockStrokes(this.pageId, (list) => blockShapeInto(list, strokeIds, before, after), this.base, blockRowUnits(this.layout, this.surface), undefined, this.hit.sourcePath);
		if (!saved) {
			this.drawLive();
			return null;
		}
		return { type: "transform", path: this.pageId, pageId: this.pageId, strokeIds, before, after };
	}

	loseBlock(): void {
		this.cancel();
	}

	cancel(): void {
		if (this.shown) this.drawLive();
		this.end();
	}

	private drawLive(): void {
		showBlockStrokes(this.pageId, this.base, this.list());
	}

	private end(): void {
		if (this.ended) return;
		this.ended = true;
		endBlockContact(this.pageId);
	}
}
