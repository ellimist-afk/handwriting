import { Platform } from "obsidian";
import type { CameraState } from "../camera/coordinates";
import type { BBox, InkStroke, InkTool } from "../ink/Stroke";
import { strokeRev } from "../ink/StrokeRev";
import { drawCommitted, drawStroke } from "../ink/StrokeRenderer";
import { inkLookKey } from "./InkOverlayConstants";
import { shiftedStroke } from "./LineAnchor";

export const SPRITE_MAX_DEVICE_PX = { mobile: 2_000_000, desktop: 8_000_000 };
export const spriteMaxDevicePx = (): number => (Platform.isMobileApp ? SPRITE_MAX_DEVICE_PX.mobile : SPRITE_MAX_DEVICE_PX.desktop);
export const spriteLayerMaxDevicePx = (): number => 4 * spriteMaxDevicePx();
export const TILE_DEVICE_PX = 1024;
export const TILE_BUILD_PER_PAINT = 16;
export const SPRITE_PAD = 3;

type Floor = { backing: number; dpr: number } | undefined;

export interface AttachedGroup {
	id: string;
	members: readonly InkStroke[];
	offset: { dx: number; dy: number };
	shown: () => readonly InkStroke[];
}

export interface HeldTile {
	id: string;
	c: HTMLCanvasElement;
	x: number;
	y: number;
}

interface Tile {
	key: string;
	x: number;
	y: number;
	w: number;
	h: number;
	pen: HTMLCanvasElement | null;
	hl: HTMLCanvasElement | null;
	done: boolean;
}

interface Sprite {
	members: readonly InkStroke[];
	revs: number[];
	zoom: number;
	backing: number;
	dpr: number;
	look: number;
	floorKey: string;
	ox: number;
	oy: number;
	box: BBox;
	tiles: Tile[];
	px: number;
	byPath: boolean;
	pending: number;
}

interface Standing { dx: number; dy: number; box: BBox }
type Stood = Map<string, Standing>;

export interface AttachedLayerCounts {
	built: number;
	translated: number;
	blits: number;
	byPath: number;
	paints: number;
	whole: number;
	wholeCommitted: number;
	wholeDirty: number;
	wholeFirst: number;
	wholeCamera: number;
	wholeBacking: number;
	invalidFollow: number;
	invalidLayout: number;
	invalidLift: number;
	byPathPxMax: number;
	tiles: number;
	spritePx: number;
	byPathBudget: number;
	byPathStrokes: number;
	blitPx: number;
	buildDeferred: number;
	tilesLastPaint: number;
	tilesPaintMax: number;
	tilesByPath: number;
	buildCapped: number;
	finishPaintsMax: number;
}

export type InvalidateReason = "follow" | "layout" | "lift";

export class AttachedLayer {
	private penCtx: CanvasRenderingContext2D | null = null;
	private hlCtx: CanvasRenderingContext2D | null = null;
	private hlLive = false;
	private backingW = 0;
	private backingH = 0;
	private backing = 0;
	private cssW = 0;
	private cssH = 0;
	private sprites = new Map<string, Sprite>();
	private paintedAt: { x: number; y: number; zoom: number; backing: number; stood: Stood } | null = null;
	private dirty: BBox[] | "all" = [];
	private occupied = false;
	onSprite: ((id: string, why: "missing" | "raster" | "members" | "revs", tiles: number, px: number) => void) | null = null;
	onDrop: ((site: "empty" | "notLive", ids: readonly string[]) => void) | null = null;
	readonly counts: AttachedLayerCounts = {
		built: 0, translated: 0, blits: 0, byPath: 0, paints: 0, whole: 0, wholeCommitted: 0, wholeDirty: 0, wholeFirst: 0, wholeCamera: 0, wholeBacking: 0,
		invalidFollow: 0, invalidLayout: 0, invalidLift: 0, byPathPxMax: 0, tiles: 0, spritePx: 0, byPathBudget: 0, byPathStrokes: 0, blitPx: 0, buildDeferred: 0,
		tilesLastPaint: 0, tilesPaintMax: 0, tilesByPath: 0, buildCapped: 0, finishPaintsMax: 0,
	};
	private tileBudget = 0;
	private capRun = 0;
	private deferred = false;
	private spritePx = 0;
	private showingIds: ReadonlySet<string> = new Set();

	constructor(
		readonly pen: HTMLCanvasElement,
		readonly hl: HTMLCanvasElement,
		private readonly makeCanvas: () => HTMLCanvasElement
	) {
		for (const c of [pen, hl]) {
			c.width = 0;
			c.height = 0;
		}
	}

	stillAt(cam: CameraState): boolean {
		const at = this.paintedAt;
		return !at || (at.x === cam.x && at.y === cam.y && at.zoom === cam.zoom);
	}

	stillNear(cam: CameraState): boolean {
		const at = this.paintedAt;
		return !at || this.paintedNear(cam, at.backing);
	}

	get buildWaits(): boolean {
		return this.deferred;
	}

	get penBlank(): boolean {
		return !this.occupied;
	}

	get hlBlank(): boolean {
		return !this.occupied || !this.hlLive;
	}

	get live(): boolean {
		return this.backingW > 0;
	}

	release(): void {
		for (const c of [this.pen, this.hl]) {
			c.width = 0;
			c.height = 0;
		}
		this.backingW = this.backingH = 0;
		this.hlLive = false;
		this.occupied = false;
		this.paintedAt = null;
		this.dirty = [];
	}

	moved(rects: readonly BBox[]): void {
		if (this.dirty === "all") return;
		for (const r of rects) this.dirty.push(r);
	}

	private sweepStood(stood: Stood, groups: readonly AttachedGroup[], note: (() => ReadonlyMap<string, readonly InkStroke[]>) | null, cam: CameraState, k: number, rects: BBox[]): readonly AttachedGroup[] {
		const size = stood.size;
		if (size === 0) return groups;
		const add = (b: BBox): void => {
			if (!rects.some((r) => r.x <= b.x && r.y <= b.y && r.x + r.width >= b.x + b.width && r.y + r.height >= b.y + b.height)) rects.push(b);
		};
		const sameSpot = (a: BBox, b: BBox): boolean =>
			Math.round((a.x - cam.x) * k) === Math.round((b.x - cam.x) * k) && Math.round((a.y - cam.y) * k) === Math.round((b.y - cam.y) * k);
		let here = 0;
		for (const g of groups) {
			const was = stood.get(g.id);
			if (!was) continue;
			here++;
			if (was.dx === g.offset.dx && was.dy === g.offset.dy) continue;
			const now = shownBox(g, cam.zoom);
			if (now && sameSpot(was.box, now)) {
				was.dx = g.offset.dx;
				was.dy = g.offset.dy;
				continue;
			}
			stood.delete(g.id);
			add(was.box);
			if (now) add(now);
		}
		if (here === size) return groups;
		const given = new Set(groups.map((g) => g.id)), own = note?.(), unread: AttachedGroup[] = [];
		for (const [id, { dx, dy, box }] of stood) {
			if (given.has(id)) continue;
			const members = own?.get(id);
			if (members?.length) unread.push({ id, members, offset: { dx, dy }, shown: () => members.map((s) => shiftedStroke(s, dy, dx)) });
			else {
				stood.delete(id);
				add(box);
			}
		}
		if (!own || unread.length === 0 || rects.length === 0) return groups;
		for (const g of unread) {
			const now = shownBox(g, cam.zoom);
			add(stood.get(g.id)!.box);
			if (now) add(now);
			stood.delete(g.id);
		}
		const order = new Map([...own.keys()].map((id, i) => [id, i])), at = (g: AttachedGroup): number => order.get(g.id) ?? order.size;
		return [...groups, ...unread].sort((a, b) => at(a) - at(b));
	}

	invalidate(reason: InvalidateReason): void {
		if (reason === "follow") this.counts.invalidFollow++;
		else if (reason === "layout") this.counts.invalidLayout++;
		else this.counts.invalidLift++;
		this.dirty = "all";
	}

	translated(id: string, dy: number): void {
		const sp = this.sprites.get(id);
		if (!sp || sp.byPath || sp.revs.length !== sp.members.length) return;
		sp.oy += dy;
		sp.box = { x: sp.box.x, y: sp.box.y + dy, width: sp.box.width, height: sp.box.height };
		sp.revs = sp.members.map(strokeRev);
		this.counts.translated++;
	}

	private releaseStale(now: Sprite, building: string): void {
		for (const [id, sp] of this.sprites) {
			if (id === building || this.showingIds.has(id)) continue;
			if (sp.zoom === now.zoom && sp.backing === now.backing && sp.dpr === now.dpr && sp.look === now.look && sp.floorKey === now.floorKey) continue;
			this.spritePx -= sp.px;
			this.sprites.delete(id);
		}
	}

	private dropUnkept(keep: ReadonlySet<string>, site: "empty" | "notLive"): void {
		for (const [id, sp] of this.sprites) {
			if (keep.has(id)) continue;
			this.spritePx -= sp.px;
			this.sprites.delete(id);
			if (this.onDrop) this.onDrop(site, [id]);
		}
	}

	clearSprites(): void {
		this.sprites.clear();
		this.spritePx = 0;
	}

	canvasesRestored(): void {
		this.clearSprites();
		this.backing = 0;
		this.paintedAt = null;
		this.occupied = false;
		this.dirty = "all";
	}

	private paintedNear(cam: CameraState, backing: number): boolean {
		const at = this.paintedAt;
		if (!at || at.zoom !== cam.zoom || at.backing !== backing) return false;
		const k = cam.zoom * backing;
		return Math.abs((cam.x - at.x) * k) < 1 / 16 && Math.abs((cam.y - at.y) * k) < 1 / 16;
	}

	heldTiles(cam: CameraState, groups: readonly AttachedGroup[], rect: BBox, floor: Floor, backing: number): { pen: HeldTile[]; hl: HeldTile[] } | null {
		const at = this.paintedAt;
		if (!at || !this.paintedNear(cam, backing)) return null;
		const look = inkLookKey(), floorKey = floor ? `${floor.backing}/${floor.dpr}` : "", dpr = floor?.dpr ?? 0;
		const view: BBox = { x: cam.x, y: cam.y, width: this.cssW / cam.zoom, height: this.cssH / cam.zoom };
		const out: { pen: HeldTile[]; hl: HeldTile[] } = { pen: [], hl: [] };
		for (const g of groups) {
			const shown = shownBox(g, cam.zoom);
			if (!shown) continue;
			const inView = overlaps(shown, view);
			if (!inView && !overlaps(shown, rect)) continue;
			const sp = this.sprites.get(g.id);
			const current = !!sp && !sp.byPath && sp.pending === 0 && sp.zoom === cam.zoom && sp.backing === backing && sp.dpr === dpr && sp.look === look &&
				sp.floorKey === floorKey && sameMembers(sp, g.members);
			if (!current) {
				if (inView) return null;
				continue;
			}
			const dx = Math.round((sp.ox + g.offset.dx - at.x) * cam.zoom * backing);
			const dy = Math.round((sp.oy + g.offset.dy - at.y) * cam.zoom * backing);
			for (const t of sp.tiles) {
				if (t.pen) out.pen.push({ id: g.id, c: t.pen, x: dx + t.x, y: dy + t.y });
				if (t.hl) out.hl.push({ id: g.id, c: t.hl, x: dx + t.x, y: dy + t.y });
			}
		}
		return out;
	}

	buildIn(cam: CameraState, groups: readonly AttachedGroup[], rect: BBox, floor: Floor, backing: number, more: () => boolean): boolean {
		if (!this.stillNear(cam) || !(backing > 0)) return false;
		let first = true;
		for (const g of groups) {
			const shown = shownBox(g, cam.zoom);
			if (!shown || !overlaps(shown, rect)) continue;
			for (;;) {
				if (!first && !more()) return true;
				this.tileBudget = 1;
				const sp = this.sprite(g, cam.zoom, backing, floor, true, true);
				const drew = this.tileBudget === 0;
				this.tileBudget = 0;
				if (drew) first = false;
				if (sp.byPath || sp.pending === 0) break;
			}
		}
		return false;
	}

	paint(cam: CameraState, groups: readonly AttachedGroup[], committedAll: boolean, floor: Floor, size: { backingW: number; backingH: number; backing: number; cssW: number; cssH: number }, build = true, keep: ReadonlySet<string> | null = null, note: (() => ReadonlyMap<string, readonly InkStroke[]>) | null = null): void {
		this.deferred = false;
		this.tileBudget = build ? TILE_BUILD_PER_PAINT : 0;
		this.counts.tilesLastPaint = 0;
		if (groups.length === 0) {
			if (this.occupied) this.wipe();
			if (keep) this.dropUnkept(keep, "empty");
			else {
				if (this.onDrop && this.sprites.size > 0) this.onDrop("empty", [...this.sprites.keys()]);
				this.clearSprites();
			}
			this.dirty = [];
			return;
		}
		const { backingW, backingH, backing } = size;
		if (!(backingW > 0 && backingH > 0 && backing > 0)) return;
		this.cssW = size.cssW;
		this.cssH = size.cssH;
		if (this.backingW !== backingW || this.backingH !== backingH || this.backing !== backing) this.allocate(backingW, backingH, backing);
		if (!this.penCtx) return;
		const needHl = groups.some((g) => g.members.some((s) => s.tool === "highlighter"));
		if (needHl && !this.hlLive) this.allocateHl();
		const at = this.paintedAt;
		const whole = committedAll || this.dirty === "all" || !at || at.x !== cam.x || at.y !== cam.y || at.zoom !== cam.zoom || at.backing !== backing;
		const rects = whole ? null : (this.dirty as BBox[]), stood = whole ? new Map<string, Standing>() : at.stood;
		if (rects) groups = this.sweepStood(stood, groups, note, cam, cam.zoom * backing, rects);
		const dirtyAll = this.dirty === "all";
		this.dirty = [];
		if (rects && rects.length === 0) return;
		this.counts.paints++;
		if (whole) {
			const c = this.counts;
			c.whole++;
			if (!at) c.wholeFirst++;
			else if (committedAll) c.wholeCommitted++;
			else if (dirtyAll) c.wholeDirty++;
			else if (at.backing !== backing) c.wholeBacking++;
			else c.wholeCamera++;
		}
		if (keep) this.dropUnkept(keep, "notLive");
		else {
			const live = new Set<string>();
			for (const g of groups) live.add(g.id);
			this.dropUnkept(live, "notLive");
		}
		const view: BBox = { x: cam.x, y: cam.y, width: this.cssW / cam.zoom, height: this.cssH / cam.zoom };
		const showing: AttachedGroup[] = [];
		for (const g of groups) {
			const shown = shownBox(g, cam.zoom);
			if (!shown || !overlaps(shown, view)) continue;
			if (rects && !rects.some((r) => overlaps(shown, r))) continue;
			showing.push(g);
			stood.set(g.id, { dx: g.offset.dx, dy: g.offset.dy, box: shown });
		}
		this.showingIds = new Set(showing.map((g) => g.id));
		for (const [ctx, tool] of [[this.penCtx, "pen"], [this.hlLive ? this.hlCtx : null, "highlighter"]] as const) {
			if (!ctx) continue;
			ctx.save();
			if (rects) {
				ctx.beginPath();
				for (const r of rects) {
					const k = cam.zoom * backing;
					const x0 = Math.floor((r.x - cam.x) * k) / backing, y0 = Math.floor((r.y - cam.y) * k) / backing;
					const x1 = Math.ceil((r.x + r.width - cam.x) * k) / backing, y1 = Math.ceil((r.y + r.height - cam.y) * k) / backing;
					ctx.rect(x0, y0, x1 - x0, y1 - y0);
					ctx.clearRect(x0, y0, x1 - x0, y1 - y0);
				}
				ctx.clip();
			} else {
				ctx.setTransform(1, 0, 0, 1, 0, 0);
				ctx.clearRect(0, 0, this.backingW, this.backingH);
				ctx.setTransform(backing, 0, 0, backing, 0, 0);
			}
			for (const g of showing) {
				const sp = this.sprite(g, cam.zoom, backing, floor, !rects, build);
				if (sp.byPath) {
					this.counts.byPath++;
					for (const s of g.shown()) {
						if (s.tool !== tool || !overlaps(s.bbox, view)) continue;
						if (rects && !rects.some((r) => overlaps(s.bbox, r))) continue;
						this.counts.byPathStrokes++;
						drawStroke(ctx, cam, s, undefined, true, undefined, floor);
					}
					continue;
				}
				const dx = Math.round((sp.ox + g.offset.dx - cam.x) * cam.zoom * backing);
				const dy = Math.round((sp.oy + g.offset.dy - cam.y) * cam.zoom * backing);
				const k = sp.zoom * sp.backing;
				let members: readonly InkStroke[] | null = null;
				for (const t of sp.tiles) {
					const img = tool === "pen" ? t.pen : t.hl;
					if (t.done && !img) continue;
					const at: BBox = { x: sp.ox + g.offset.dx + t.x / k, y: sp.oy + g.offset.dy + t.y / k, width: t.w / k, height: t.h / k };
					if (!overlaps(at, view)) continue;
					if (rects && !rects.some((r) => overlaps(at, r))) continue;
					if (!t.done) {
						members ??= g.shown();
						this.counts.tilesByPath++;
						ctx.save();
						ctx.beginPath();
						ctx.rect((dx + t.x) / backing, (dy + t.y) / backing, t.w / backing, t.h / backing);
						ctx.clip();
						for (const s of members) {
							if (s.tool !== tool || !overlaps(s.bbox, at) || !overlaps(s.bbox, view)) continue;
							if (rects && !rects.some((r) => overlaps(s.bbox, r))) continue;
							this.counts.byPathStrokes++;
							drawStroke(ctx, cam, s, undefined, true, undefined, floor);
						}
						ctx.restore();
						continue;
					}
					if (!img) continue;
					ctx.save();
					ctx.setTransform(1, 0, 0, 1, 0, 0);
					ctx.drawImage(img, dx + t.x, dy + t.y);
					ctx.restore();
					this.counts.blits++;
					this.counts.blitPx += t.w * t.h;
				}
			}
			ctx.restore();
		}
		this.occupied = true;
		if (whole) this.paintedAt = { x: cam.x, y: cam.y, zoom: cam.zoom, backing, stood };
		const c = this.counts;
		c.tilesPaintMax = Math.max(c.tilesPaintMax, c.tilesLastPaint);
		let waiting = false;
		for (const g of showing) if ((this.sprites.get(g.id)?.pending ?? 0) > 0) waiting = true;
		if (waiting) {
			this.deferred = true;
			if (build) c.buildCapped++;
			this.capRun++;
		} else {
			c.finishPaintsMax = Math.max(c.finishPaintsMax, this.capRun + 1);
			this.capRun = 0;
		}
		if (this.deferred) this.dirty = "all";
	}

	private sprite(g: AttachedGroup, zoom: number, backing: number, floor: Floor, mayBuild: boolean, build: boolean): Sprite {
		const look = inkLookKey(), floorKey = floor ? `${floor.backing}/${floor.dpr}` : "", dpr = floor?.dpr ?? 0;
		const old = this.sprites.get(g.id);
		const sameRaster = !!old && old.zoom === zoom && old.backing === backing && old.dpr === dpr && old.look === look && old.floorKey === floorKey;
		if (old && sameRaster && sameMembers(old, g.members)) {
			if (old.pending > 0 && mayBuild) this.drawTiles(g, old, floor);
			return old;
		}
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		for (const s of g.members) {
			const b = s.bbox;
			if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
			x0 = Math.min(x0, b.x);
			y0 = Math.min(y0, b.y);
			x1 = Math.max(x1, b.x + b.width);
			y1 = Math.max(y1, b.y + b.height);
		}
		const pad = SPRITE_PAD / zoom;
		const ox = x0 - pad, oy = y0 - pad;
		const cssW = (x1 - x0) * zoom + 2 * SPRITE_PAD, cssH = (y1 - y0) * zoom + 2 * SPRITE_PAD;
		const w = Math.ceil(cssW * backing) + 1, h = Math.ceil(cssH * backing) + 1;
		const box: BBox = { x: ox, y: oy, width: cssW / zoom, height: cssH / zoom };
		if (!mayBuild && old && sameRaster) {
			return { ...old, members: g.members, revs: [], box, ox, oy, tiles: [], px: 0, byPath: Number.isFinite(x0), pending: 0 };
		}
		if (!build) {
			if (!this.deferred) this.counts.buildDeferred++;
			this.deferred = true;
			return { members: g.members, revs: [], zoom, backing, dpr, look, floorKey, ox, oy, box, tiles: [], px: 0, byPath: Number.isFinite(x0), pending: 0 };
		}
		const sp: Sprite = { members: g.members, revs: g.members.map(strokeRev), zoom, backing, dpr, look, floorKey, ox, oy, box, tiles: [], px: 0, byPath: false, pending: 0 };
		if (old) this.spritePx -= old.px;
		const reuse = new Map<string, Tile>();
		for (const t of old?.tiles ?? []) reuse.set(t.key, t);
		const tilePad = SPRITE_PAD * backing;
		const plan = !(x1 > x0 || y1 > y0) || !(w > 0 && h > 0) || !Number.isFinite(w * h) ? null : tilesFor(g.members, ox, oy, zoom * backing, tilePad, w, h);
		if (!plan) {
			sp.byPath = Number.isFinite(x0);
			if (!sp.byPath) sp.box = { x: 0, y: 0, width: 0, height: 0 };
		} else if (plan.px > spriteMaxDevicePx()) {
			sp.byPath = true;
			this.counts.byPathPxMax = Math.max(this.counts.byPathPxMax, plan.px);
		} else if (this.spritePx + plan.px > spriteLayerMaxDevicePx() && (this.releaseStale(sp, g.id), this.spritePx + plan.px > spriteLayerMaxDevicePx())) {
			sp.byPath = true;
			this.counts.byPathBudget++;
		} else {
			const hasPen = g.members.some((s) => s.tool === "pen"), hasHl = g.members.some((s) => s.tool === "highlighter");
			for (const t of plan.tiles) {
				const was = reuse.get(t.key);
				t.pen = hasPen ? was?.pen ?? null : null;
				t.hl = hasHl ? was?.hl ?? null : null;
			}
			sp.tiles = plan.tiles;
			sp.pending = plan.tiles.length;
			sp.px = plan.px;
			this.spritePx += plan.px;
			this.counts.spritePx = Math.max(this.counts.spritePx, this.spritePx);
			this.counts.tiles += plan.tiles.length;
			this.counts.built++;
		}
		this.sprites.set(g.id, sp);
		if (this.onSprite) {
			const why = !old ? "missing" : !sameRaster ? "raster" : old.members.length !== g.members.length || old.members.some((m, i) => m !== g.members[i]) ? "members" : "revs";
			this.onSprite(g.id, why, sp.tiles.length, sp.px);
		}
		if (sp.pending > 0) this.drawTiles(g, sp, floor);
		return sp;
	}

	private drawTiles(g: AttachedGroup, sp: Sprite, floor: Floor): void {
		const { zoom, backing, ox, oy } = sp;
		const tilePad = SPRITE_PAD * backing;
		const tools = (["pen", "highlighter"] as InkTool[]).filter((tool) => g.members.some((s) => s.tool === tool));
		for (const t of sp.tiles) {
			if (this.tileBudget <= 0) return;
			if (t.done) continue;
			const cam: CameraState = { x: ox + (t.x - tilePad) / (zoom * backing), y: oy + (t.y - tilePad) / (zoom * backing), zoom };
			for (const tool of tools) {
				const c = (tool === "pen" ? t.pen : t.hl) ?? this.makeCanvas();
				c.width = t.w;
				c.height = t.h;
				const ctx = c.getContext("2d");
				if (!ctx) continue;
				ctx.setTransform(backing, 0, 0, backing, -tilePad, -tilePad);
				drawCommitted(ctx, cam, g.members, (t.w + 2 * tilePad) / backing, (t.h + 2 * tilePad) / backing, true, tool, false, floor);
				if (tool === "pen") t.pen = c;
				else t.hl = c;
			}
			t.done = true;
			sp.pending--;
			this.tileBudget--;
			this.counts.tilesLastPaint++;
		}
	}

	private allocate(backingW: number, backingH: number, backing: number): void {
		this.backingW = backingW;
		this.backingH = backingH;
		this.backing = backing;
		this.pen.width = backingW;
		this.pen.height = backingH;
		this.penCtx = this.pen.getContext("2d");
		this.penCtx?.setTransform(backing, 0, 0, backing, 0, 0);
		if (this.hlLive) this.allocateHl();
		this.paintedAt = null;
		this.occupied = false;
	}

	private allocateHl(): void {
		this.hl.width = this.backingW;
		this.hl.height = this.backingH;
		this.hlCtx = this.hl.getContext("2d");
		this.hlCtx?.setTransform(this.backing, 0, 0, this.backing, 0, 0);
		this.hlLive = !!this.hlCtx;
		this.paintedAt = null;
	}

	private wipe(): void {
		for (const ctx of [this.penCtx, this.hlCtx]) {
			if (!ctx) continue;
			ctx.save();
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.clearRect(0, 0, this.backingW, this.backingH);
			ctx.restore();
		}
		this.occupied = false;
		this.paintedAt = null;
	}
}

function tilesFor(members: readonly InkStroke[], ox: number, oy: number, k: number, pad: number, w: number, h: number): { tiles: Tile[]; px: number } {
	const T = TILE_DEVICE_PX, cols = Math.ceil(w / T), rows = Math.ceil(h / T);
	const seen = new Map<string, Tile>();
	for (const s of members) {
		const b = s.bbox;
		if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
		const i0 = Math.max(0, Math.floor(((b.x - ox) * k - pad) / T)), i1 = Math.min(cols - 1, Math.floor(((b.x + b.width - ox) * k + pad) / T));
		const j0 = Math.max(0, Math.floor(((b.y - oy) * k - pad) / T)), j1 = Math.min(rows - 1, Math.floor(((b.y + b.height - oy) * k + pad) / T));
		for (let j = j0; j <= j1; j++) {
			for (let i = i0; i <= i1; i++) {
				const key = i + "," + j;
				if (seen.has(key)) continue;
				seen.set(key, { key, x: i * T, y: j * T, w: Math.min(T, w - i * T), h: Math.min(T, h - j * T), pen: null, hl: null, done: false });
			}
		}
	}
	const tiles = [...seen.values()];
	let px = 0;
	for (const t of tiles) px += t.w * t.h;
	return { tiles, px };
}

function shownBox(g: AttachedGroup, zoom: number): BBox | null {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const s of g.members) {
		const b = s.bbox;
		if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
		x0 = Math.min(x0, b.x);
		y0 = Math.min(y0, b.y);
		x1 = Math.max(x1, b.x + b.width);
		y1 = Math.max(y1, b.y + b.height);
	}
	if (!Number.isFinite(x0)) return null;
	const pad = SPRITE_PAD / zoom;
	const cssW = (x1 - x0) * zoom + 2 * SPRITE_PAD, cssH = (y1 - y0) * zoom + 2 * SPRITE_PAD;
	return { x: x0 - pad + g.offset.dx, y: y0 - pad + g.offset.dy, width: cssW / zoom, height: cssH / zoom };
}

function sameMembers(sp: Sprite, members: readonly InkStroke[]): boolean {
	if (sp.members.length !== members.length) return false;
	for (let i = 0; i < members.length; i++) {
		const s = members[i]!;
		if (sp.members[i] !== s || sp.revs[i] !== strokeRev(s)) return false;
	}
	return true;
}

const overlaps = (a: BBox, b: BBox): boolean =>
	a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
