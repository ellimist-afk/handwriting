import { InkStroke } from "../ink/Stroke";
import { drawStroke } from "../ink/StrokeRenderer";
import { installMethods } from "./InstallMethods";
import { committedFloorFor, EXTENT_PIECE_MS, EXTENT_PIECE_RETRY_MS, extentPairCapPx, extentRasterFits, inkLookKey, inlineInk, type RasterCamera, standInFactorFits, type InkOverlayPlugin } from "./InkOverlay";

const OVERVIEW_SHARP_SLACK = 0.01;

export interface OverviewPicture {
	path: string; pen: HTMLCanvasElement; hl: HTMLCanvasElement | null; at: { x: number; y: number; zoom: number }; backing: number;
	dpr: number; look: number; strokes: readonly InkStroke[]; count: number; generation: number;
}

export interface OverviewBuild extends Omit<OverviewPicture, "pen" | "hl"> {
	w: number; h: number; hasHl: boolean; floor: ReturnType<typeof committedFloorFor>;
	pen: HTMLCanvasElement | null; hl: HTMLCanvasElement | null; next: number; timer: number;
}

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		overview?: OverviewPicture | null;
		overviewBuild?: OverviewBuild | null;
		heldRetryOwed?: boolean;
		armOverviewBuild(cam: RasterCamera, strokes: readonly InkStroke[], reason?: "ink" | "pull"): void;
		scheduleOverviewPiece(ms: number, first?: boolean): void;
		runOverviewPiece(finish?: boolean): void;
		overviewHolds(ov: OverviewPicture | OverviewBuild, strokes: readonly InkStroke[]): boolean;
		drawIntoOverview(path: string, added: readonly InkStroke[]): void;
		dropOverview(): void;
	}
}

export function overviewScale(spanW: number, spanH: number): number {
	if (!(spanW >= 0) || !(spanH >= 0) || !Number.isFinite(spanW + spanH)) return 0;
	const fits = (s: number) => extentRasterFits(Math.ceil(spanW * s) + 4, Math.ceil(spanH * s) + 4);
	if (fits(1)) return 1;
	let lo = 0, hi = 1;
	for (let i = 0; i < 30; i++) {
		const m = (lo + hi) / 2;
		if (fits(m)) lo = m;
		else hi = m;
	}
	return lo;
}

	function armOverviewBuild(this: InkOverlayPlugin, cam: RasterCamera, strokes: readonly InkStroke[], reason?: "ink" | "pull"): void {
		if (reason !== "pull" && this.pinchHeld() && !this.previewPaperSettling) return;
		if (!reason && this.repaintScrollOnly) return;
		if (this.frame.locked || this.builder !== null || this.retiring) return;
		const path = this.filePath(), backing = this.committedBacking ?? 0;
		const held = this.overviewBuild ?? this.overview;
		if (held && held.at.zoom === cam.zoom && this.overviewHolds(held, strokes)) return;
		dropOverviewBuild(this);
		const ov = this.overview ?? null;
		const kept = ov && ov.pen.width > 0 && this.overviewHolds(ov, strokes) ? ov : null;
		if (!kept) this.dropOverview();
		if (!path || !(backing > 0) || !Number.isFinite(backing) || !(cam.zoom > 0) || strokes.length === 0) { this.dropOverview(); return; }
		const kKept = kept ? kept.at.zoom * kept.backing : 0, f = kept ? (cam.zoom * backing) / kKept : 0;
		const copies = kept !== null && Number.isFinite(f) && standInFactorFits(f);
		if (copies && kKept >= cam.zoom * backing) return;
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		for (const s of strokes) {
			const b = s.bbox;
			if (b.x < x0) x0 = b.x;
			if (b.y < y0) y0 = b.y;
			if (b.x + b.width > x1) x1 = b.x + b.width;
			if (b.y + b.height > y1) y1 = b.y + b.height;
		}
		if (!Number.isFinite(x0 + y0 + x1 + y1)) { this.dropOverview(); return; }
		const k = cam.zoom * backing, s = overviewScale((x1 - x0) * k, (y1 - y0) * k);
		if (!(s > 0)) { this.dropOverview(); return; }
		const ks = k * s, w = Math.ceil((x1 - x0) * ks) + 4, h = Math.ceil((y1 - y0) * ks) + 4;
		if (copies && kKept >= ks * (1 - OVERVIEW_SHARP_SLACK)) return;
		const hasHl = strokes.some(st => st.tool === "highlighter");
		if (kept) {
			const px = (c: HTMLCanvasElement, hl: unknown) => c.width * c.height * (hl ? 2 : 1);
			const stand = this.standIn && this.standIn.pen.width > 0 ? px(this.standIn.pen, this.standIn.hl) : 0;
			if (px(kept.pen, kept.hl) + w * h * (hasHl ? 2 : 1) + stand > extentPairCapPx()) this.dropOverview();
		}
		this.overviewBuild = {
			path, at: { x: x0 - 2 / ks, y: y0 - 2 / ks, zoom: cam.zoom }, backing: backing * s, dpr: this.dpr, look: inkLookKey(), strokes,
			count: strokes.length, generation: inlineInk.generation(path), w, h, hasHl, floor: committedFloorFor(backing * s, this.dpr),
			pen: null, hl: null, next: 0, timer: 0,
		};
		if (reason !== "pull") this.scheduleOverviewPiece(0, true);
	}

	function scheduleOverviewPiece(this: InkOverlayPlugin, ms: number, first = false): void {
		const b = this.overviewBuild;
		if (!b || b.timer !== 0) return;
		const run = () => {
			if (this.overviewBuild !== b) return;
			b.timer = 0;
			this.runOverviewPiece();
		};
		if (ms > 0) {
			b.timer = this.winRef.setTimeout(run, ms);
			return;
		}
		b.timer = -1;
		const post = () => {
			if (this.overviewBuild !== b) return;
			const MC = (this.winRef as Window & { MessageChannel?: typeof MessageChannel }).MessageChannel ?? MessageChannel;
			const ch = new MC();
			ch.port1.onmessage = () => { ch.port1.close(); run(); };
			ch.port2.postMessage(0);
		};
		if (first || this.bounceState) this.winRef.requestAnimationFrame(post);
		else post();
	}

	function runOverviewPiece(this: InkOverlayPlugin, finish = false): void {
		const b = this.overviewBuild;
		if (!b || this.retiring) return;
		if (!this.overviewHolds(b, this.committedStrokes(this.freeStrokes(b.path)))) { this.dropOverview(); return; }
		if (!finish && (this.extentBuild || !this.extentPieceAllowed())) { this.scheduleOverviewPiece(EXTENT_PIECE_RETRY_MS); return; }
		if (!finish && this.indexDirty) {
			const path = this.filePath();
			this.rebuildIndex(path ? this.committedStrokes(this.noteStrokes(path)) : [], "idle");
			this.scheduleOverviewPiece(0);
			return;
		}
		const t0 = performance.now();
		if (!b.pen) {
			const layer = (): HTMLCanvasElement | null => {
				const c = this.committedCanvas.cloneNode(false) as HTMLCanvasElement;
				c.width = b.w; c.height = b.h;
				const ctx = c.getContext("2d");
				if (!ctx) return null;
				ctx.setTransform(b.backing, 0, 0, b.backing, 0, 0);
				return c;
			};
			b.pen = layer();
			b.hl = b.hasHl ? layer() : null;
			if (!b.pen || (b.hasHl && !b.hl)) { this.dropOverview(); return; }
		}
		const pen = b.pen.getContext("2d")!, hl = b.hl?.getContext("2d") ?? null;
		while (b.next < b.count) {
			const s = b.strokes[b.next++]!;
			const ctx = s.tool === "pen" ? pen : s.tool === "highlighter" ? hl : null;
			if (ctx) drawStroke(ctx, b.at, s, undefined, true, undefined, b.floor);
			if (!finish && performance.now() - t0 >= EXTENT_PIECE_MS) break;
		}
		if (b.next < b.count) { this.scheduleOverviewPiece(0); return; }
		if (b.timer > 0) this.winRef.clearTimeout(b.timer);
		const old = this.overview ?? null;
		this.overviewBuild = null;
		this.overview = {
			path: b.path, pen: b.pen, hl: b.hl, at: b.at, backing: b.backing, dpr: b.dpr, look: b.look, strokes: b.strokes, count: b.count,
			generation: b.generation,
		};
		if (old) releaseOverview(this, old);
	}

	function overviewHolds(this: InkOverlayPlugin, ov: OverviewPicture | OverviewBuild, strokes: readonly InkStroke[]): boolean {
		const path = this.filePath();
		return !!path && ov.path === path && ov.dpr === this.dpr && ov.look === inkLookKey() && ov.strokes === strokes &&
			ov.count === strokes.length && ov.generation === inlineInk.generation(path) && !(ov.hl && this.highlightPairDeferred);
	}

	function drawIntoOverview(this: InkOverlayPlugin, path: string, added: readonly InkStroke[]): void {
		const b = this.overviewBuild ?? null, ov = b ? null : this.overview ?? null, held = b ?? ov, now = this.freeStrokes(path);
		if (!held || held.path !== path || now !== held.strokes || now.length !== held.count + added.length) return;
		const k = held.at.zoom * held.backing, w = b ? b.w : ov!.pen.width, h = b ? b.h : ov!.pen.height, hasHl = b ? b.hasHl : !!ov!.hl;
		const x0 = held.at.x, y0 = held.at.y, x1 = x0 + w / k, y1 = y0 + h / k;
		for (let i = 0; i < added.length; i++) {
			const s = added[i]!, bb = s.bbox;
			if (now[held.count + i] !== s) return;
			if (bb.x < x0 || bb.y < y0 || bb.x + bb.width > x1 || bb.y + bb.height > y1 || (s.tool === "highlighter" && !hasHl)) {
				queueMicrotask(() => {
					if (!this.container || this.retiring || this.filePath() !== path || !this.lastPaintCam ||
						(this.overviewBuild ?? this.overview) !== held) return;
					this.armOverviewBuild(this.lastPaintCam, this.committedStrokes(this.freeStrokes(path)), "ink");
				});
				return;
			}
		}
		if (ov) {
			const pen = ov.pen.getContext("2d"), hl = ov.hl?.getContext("2d") ?? null;
			if (!pen || (ov.hl && !hl)) return;
			const floor = committedFloorFor(ov.backing, ov.dpr);
			for (const s of added) {
				const ctx = s.tool === "pen" ? pen : s.tool === "highlighter" ? hl : null;
				if (!ctx) continue;
				ctx.setTransform(ov.backing, 0, 0, ov.backing, 0, 0);
				drawStroke(ctx, ov.at, s, undefined, true, undefined, floor);
			}
		}
		held.count = now.length;
		held.generation = inlineInk.generation(path);
	}

	function dropOverview(this: InkOverlayPlugin): void {
		const ov = this.overview;
		dropOverviewBuild(this);
		this.overview = null;
		if (ov) releaseOverview(this, ov);
	}

function dropOverviewBuild(o: InkOverlayPlugin): void {
	const b = o.overviewBuild;
	o.overviewBuild = null;
	if (!b) return;
	if (b.timer > 0) o.winRef.clearTimeout(b.timer);
	freeCanvases(b.pen, b.hl);
}

function releaseOverview(o: InkOverlayPlugin, ov: OverviewPicture): void {
	if (o.heldRaster?.src.pen === ov.pen) o.takeDownHeldRaster();
	freeCanvases(ov.pen, ov.hl);
}

function freeCanvases(...cs: (HTMLCanvasElement | null)[]): void {
	for (const c of cs) {
		if (!c) continue;
		c.width = 0;
		c.height = 0;
	}
}

export function installOverview(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		armOverviewBuild,
		scheduleOverviewPiece,
		runOverviewPiece,
		overviewHolds,
		drawIntoOverview,
		dropOverview,
	});
}
