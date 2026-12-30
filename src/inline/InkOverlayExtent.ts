import { Platform } from "obsidian";

import { BBox, InkStroke } from "../ink/Stroke";
import { drawStroke } from "../ink/StrokeRenderer";
import { installMethods } from "./InstallMethods";
import { committedFloorFor, EXTENT_PIECE_MS, EXTENT_PIECE_RETRY_MS, EXTENT_SCROLL_QUIET_MS, extentPairCapPx, extentPairFits, extentRasterFits, inkLookKey, inlineInk, type RasterCamera, type ShownInk, standInFactorFits, type StandInMark, ZOOM_STAND_IN_ENABLED, type InkOverlayPlugin } from "./InkOverlay";

const STAND_IN_SHRINK_MIN = 0.5;

const heads = new WeakMap<object, InkStroke[]>();

	function addedAtEnd(picture: object, count: number, list: readonly InkStroke[]): boolean {
		const head = heads.get(picture);
		if (!head || head.length !== count || list.length <= count) return false;
		for (let i = 0; i < count; i++) if (list[i] !== head[i]) return false;
		return true;
	}

export function sharedBox(a: BBox, b: BBox): BBox {
	const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
	return { x, y, width: Math.min(a.x + a.width, b.x + b.width) - x, height: Math.min(a.y + a.height, b.y + b.height) - y };
}

export function boxHolds(box: BBox, b: BBox, slack = 0): boolean {
	return b.x >= box.x - slack && b.y >= box.y - slack && b.x + b.width <= box.x + box.width + slack && b.y + b.height <= box.y + box.height + slack;
}

	function shownInCopy(was: ShownInk | null, view: BBox, strokes: readonly InkStroke[]): ShownInk {
		const cut = new Set<string>();
		for (const s of strokes) if (was?.cut.has(s.id) || !boxHolds(view, s.bbox)) cut.add(s.id);
		return { box: was ? sharedBox(was.box, view) : view, cut };
	}

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		extentBuildAllowed(): boolean;
		armExtentBuild(cam: RasterCamera, strokes: readonly InkStroke[], floor: ReturnType<typeof committedFloorFor>): void;
		scheduleExtentPiece(ms: number, first?: boolean): void;
		extentPieceAllowed(): boolean;
		extentBuildHolds(b: NonNullable<InkOverlayPlugin["extentBuild"]>): boolean;
		runExtentPiece(): void;
		dropExtentBuild(): void;
		usableExtent(cam: RasterCamera, strokes: readonly InkStroke[]): NonNullable<InkOverlayPlugin["extentRaster"]> | null;
		extentHolds(ext: NonNullable<InkOverlayPlugin["extentRaster"]>, cam: RasterCamera, strokes: readonly InkStroke[]): boolean;
		extentToStandIn(strokes: readonly InkStroke[]): void;
		takeStandIn(paintedDpr: number, backing: number): void;
		usableStandIn(strokes: readonly InkStroke[], wholeFrame: boolean, cam: RasterCamera): NonNullable<InkOverlayPlugin["standIn"]> | null;
		dropStandIn(): void;
		retryStandInLater(): void;
		repaintOverStandIn(): void;
		copyFromStandIn(st: NonNullable<InkOverlayPlugin["standIn"]>, cam: RasterCamera, rect: BBox | null, strokes: readonly InkStroke[], floor: ReturnType<typeof committedFloorFor>): boolean;
		standInMarkNow(cam: RasterCamera, strokes: readonly InkStroke[]): StandInMark;
		standInMarkHolds(mark: StandInMark, cam: RasterCamera, strokes: readonly InkStroke[]): boolean;
		extentHoldsStore(path: string): boolean;
		drawIntoExtent(path: string, added: readonly InkStroke[]): void;
		copyFromExtent(ext: NonNullable<InkOverlayPlugin["extentRaster"]>, cam: RasterCamera, rect: BBox | null): boolean;
	}
}

	function extentBuildAllowed(this: InkOverlayPlugin): boolean {
		return this.cssScale < 1 && !this.repaintScrollOnly && !this.frame.locked && this.builder === null;
	}

	function shrinkStandIn(plugin: InkOverlayPlugin, at: { x: number; y: number; zoom: number }, k: number, backing: number, w: number, h: number, buildPx: number, held: number): boolean {
		const st = plugin.standIn;
		if (!st) return false;
		const layers = st.hl ? 2 : 1;
		const s = Math.min(1, Math.sqrt(Math.max(0, extentPairCapPx() - buildPx) / (w * h * layers)));
		if (!(s >= STAND_IN_SHRINK_MIN)) return false;
		const sw = Math.floor(w * s), sh = Math.floor(h * s), shrunk = sw * sh * layers, ks = k * s;
		if (!(sw > 0 && sh > 0) || !(shrunk < held) || !extentPairFits(buildPx, shrunk)) return false;
		const made: HTMLCanvasElement[] = [];
		const copy = (src: HTMLCanvasElement): HTMLCanvasElement | null => {
			const c = plugin.committedCanvas.cloneNode(false) as HTMLCanvasElement;
			made.push(c);
			c.width = sw;
			c.height = sh;
			const ctx = c.getContext("2d");
			if (!ctx) return null;
			const f = ks / (st.at.zoom * st.backing);
			ctx.drawImage(src, (st.at.x - at.x) * ks, (st.at.y - at.y) * ks, src.width * f, src.height * f);
			return c;
		};
		const pen = copy(st.pen), hl = st.hl ? copy(st.hl) : null;
		if (!pen || (st.hl && !hl)) {
			for (const c of made) { c.width = 0; c.height = 0; }
			return false;
		}
		if (plugin.heldRaster?.src.pen === st.pen) plugin.takeDownHeldRaster();
		const next = { ...st, pen, hl, at: { ...at }, backing: backing * s, mark: null };
		plugin.standIn = next;
		const head = heads.get(st);
		if (head) heads.set(next, head);
		for (const c of [st.pen, st.hl]) {
			if (!c) continue;
			c.width = 0;
			c.height = 0;
		}
		return true;
	}

	function armExtentBuild(this: InkOverlayPlugin, cam: RasterCamera, strokes: readonly InkStroke[], floor: ReturnType<typeof committedFloorFor>): void {
		const path = this.filePath(), backing = this.committedBacking ?? 0;
		const b = this.extentBuild;
		if (b && b.path === path && b.cam0.zoom === cam.zoom && b.backing === backing && b.dpr === this.dpr && b.look === inkLookKey() &&
			b.strokes === strokes && b.count === strokes.length && path !== null && b.generation === inlineInk.generation(path) && b.shownMoves === this.shownMoves) return;
		this.dropExtentBuild();
		this.extentRaster = null;
		if (!path || !(backing > 0) || !Number.isFinite(backing) || !(cam.zoom > 0) || strokes.length === 0) return;
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		for (const s of strokes) {
			const b = s.bbox;
			if (b.x < x0) x0 = b.x;
			if (b.y < y0) y0 = b.y;
			if (b.x + b.width > x1) x1 = b.x + b.width;
			if (b.y + b.height > y1) y1 = b.y + b.height;
		}
		if (!Number.isFinite(x0 + y0 + x1 + y1)) return;
		const k = cam.zoom * backing;
		const kx = Math.floor((x0 - cam.x) * k) - 2, ky = Math.floor((y0 - cam.y) * k) - 2;
		const w = Math.ceil((x1 - cam.x) * k) + 2 - kx, h = Math.ceil((y1 - cam.y) * k) + 2 - ky;
		if (!extentRasterFits(w, h)) return;
		const at = { x: cam.x + kx / k, y: cam.y + ky / k, zoom: cam.zoom };
		const held = this.standIn ? this.standIn.pen.width * this.standIn.pen.height * (this.standIn.hl ? 2 : 1) : 0;
		const buildPx = w * h * (strokes.some(s => s.tool === "highlighter") ? 2 : 1);
		if (held > 0 && !extentPairFits(buildPx, held) && !shrinkStandIn(this, at, k, backing, w, h, buildPx, held)) this.dropStandIn();
		if (Platform.isMobile) this.dropOverview();
		this.extentBuild = {
			path, cam0: { ...cam }, at, kx, ky, w, h, world: { x0: at.x, y0: at.y, x1: at.x + w / k, y1: at.y + h / k }, backing, dpr: this.dpr,
			look: inkLookKey(), floor, strokes, count: strokes.length, generation: inlineInk.generation(path),
			hasHl: strokes.some(s => s.tool === "highlighter"), pen: null, hl: null, next: 0, timer: 0, shownMoves: this.shownMoves,
		};
		heads.set(this.extentBuild, strokes.slice());
		this.scheduleExtentPiece(0, true);
	}

	function scheduleExtentPiece(this: InkOverlayPlugin, ms: number, first = false): void {
		const b = this.extentBuild;
		if (!b || b.timer !== 0) return;
		const run = () => {
			if (this.extentBuild !== b) return;
			b.timer = 0;
			this.runExtentPiece();
		};
		if (ms > 0) {
			b.timer = this.winRef.setTimeout(run, ms);
			return;
		}
		b.timer = -1;
		const post = () => {
			if (this.extentBuild !== b) return;
			const MC = (this.winRef as Window & { MessageChannel?: typeof MessageChannel }).MessageChannel ?? MessageChannel;
			const ch = new MC();
			ch.port1.onmessage = () => { ch.port1.close(); run(); };
			ch.port2.postMessage(0);
		};
		if (first || this.bounceState) this.winRef.requestAnimationFrame(post);
		else post();
	}

	function extentPieceAllowed(this: InkOverlayPlugin): boolean {
		return !this.frame.locked && this.builder === null && !(this.router?.isStroking ?? false) && !(this.router?.hasActiveNavigation ?? false) &&
			this.pinchRefScale === null && !this.repaintQueued && performance.now() - this.lastScrollAskAt >= EXTENT_SCROLL_QUIET_MS;
	}

	function extentBuildHolds(this: InkOverlayPlugin, b: NonNullable<InkOverlayPlugin["extentBuild"]>): boolean {
		const path = this.filePath(), cam = this.lastPaintCam;
		if (path !== b.path || !cam || cam.zoom !== b.cam0.zoom || this.committedBacking !== b.backing || this.dpr !== b.dpr || inkLookKey() !== b.look) return false;
		const now = this.freeStrokes(path), generation = inlineInk.generation(path);
		if (now !== b.strokes) return false;
		if (now.length === b.count) return generation === b.generation;
		if (now.length < b.count) return false;
		if (!addedAtEnd(b, b.count, now)) return false;
		const w = b.world;
		for (let i = b.count; i < now.length; i++) {
			const s = now[i]!, bb = s.bbox;
			if (!(bb.x >= w.x0 && bb.y >= w.y0 && bb.x + bb.width <= w.x1 && bb.y + bb.height <= w.y1)) return false;
			if (s.tool === "highlighter" && !b.hasHl) return false;
		}
		heads.get(b)?.push(...now.slice(b.count));
		b.count = now.length;
		b.generation = generation;
		return true;
	}

	function armOverviewAfterDrop(plugin: InkOverlayPlugin): void {
		const path = plugin.filePath(), cam = plugin.lastPaintCam;
		if (plugin.standIn || !path || !cam) return;
		const strokes = plugin.committedStrokes(plugin.freeStrokes(path));
		plugin.armOverviewWhenNoExtent(cam, strokes, plugin.usableExtent(cam, strokes));
	}

	function runExtentPiece(this: InkOverlayPlugin): void {
		const b = this.extentBuild;
		if (!b || this.retiring) return;
		if (!this.extentBuildHolds(b)) { this.dropExtentBuild(); armOverviewAfterDrop(this); this.repaintOverStandIn(); return; }
		if (!this.extentPieceAllowed()) { this.scheduleExtentPiece(EXTENT_PIECE_RETRY_MS); return; }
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
			if (!b.pen || (b.hasHl && !b.hl)) { this.dropExtentBuild(); armOverviewAfterDrop(this); this.repaintOverStandIn(); return; }
		}
		const pen = b.pen.getContext("2d")!, hl = b.hl?.getContext("2d") ?? null;
		while (b.next < b.count) {
			const s = b.strokes[b.next++]!;
			const ctx = s.tool === "pen" ? pen : s.tool === "highlighter" ? hl : null;
			if (ctx) drawStroke(ctx, b.at, s, undefined, true, undefined, b.floor);
			if (performance.now() - t0 >= EXTENT_PIECE_MS) break;
		}
		if (b.next < b.count) { this.scheduleExtentPiece(0); return; }
		const layer = this.attachedLayer, cam = this.lastPaintCam;
		if (layer?.live && cam && cam.zoom === b.cam0.zoom && layer.stillNear(cam)) {
			const groups = this.attachedGroups(b.path);
			if (groups.length > 0) {
				const rect = { x: b.world.x0, y: b.world.y0, width: b.world.x1 - b.world.x0, height: b.world.y1 - b.world.y0 };
				const more = () => performance.now() - t0 < EXTENT_PIECE_MS;
				if (!more() || layer.buildIn(cam, groups, rect, committedFloorFor(this.committedBacking, this.dpr), b.backing, more)) { this.scheduleExtentPiece(0); return; }
			}
		}
		this.extentBuild = null;
		this.extentRaster = {
			path: b.path, pen: b.pen, hl: b.hl, kx: b.kx, ky: b.ky, cam0: b.cam0, at: b.at, world: b.world, backing: b.backing, dpr: b.dpr,
			look: b.look, strokes: b.strokes, generation: b.generation, count: b.count, shownMoves: b.shownMoves,
		};
		const head = heads.get(b);
		if (head) heads.set(this.extentRaster, head);
		this.dropOverview();
		this.repaintOverStandIn();
	}

	function dropExtentBuild(this: InkOverlayPlugin): void {
		const b = this.extentBuild;
		if (!b) return;
		this.extentBuild = null;
		if (b.timer > 0) this.winRef.clearTimeout(b.timer);
		for (const c of [b.pen, b.hl]) {
			if (!c) continue;
			c.width = 0;
			c.height = 0;
		}
	}

	function usableExtent(this: InkOverlayPlugin, cam: RasterCamera, strokes: readonly InkStroke[]): NonNullable<InkOverlayPlugin["extentRaster"]> | null {
		const ext = this.extentRaster;
		if (!ext) return null;
		if (this.extentHolds(ext, cam, strokes)) return ext;
		this.extentToStandIn(strokes);
		this.extentRaster = null;
		if (this.heldRaster?.src.pen === ext.pen && this.standIn?.pen !== ext.pen) this.takeDownHeldRaster();
		return null;
	}

	function extentHolds(this: InkOverlayPlugin, ext: NonNullable<InkOverlayPlugin["extentRaster"]>, cam: RasterCamera, strokes: readonly InkStroke[]): boolean {
		const path = this.filePath();
		return !!path && ext.path === path && ext.cam0.zoom === cam.zoom && ext.backing === this.committedBacking && ext.dpr === this.dpr && ext.look === inkLookKey() &&
			ext.strokes === strokes && ext.count === strokes.length && ext.generation === inlineInk.generation(path) &&
			ext.shownMoves === this.shownMoves && !(ext.hl && this.highlightPairDeferred);
	}

	function extentToStandIn(this: InkOverlayPlugin, strokes: readonly InkStroke[]): void {
		if (!ZOOM_STAND_IN_ENABLED) return;
		const ext = this.extentRaster, path = this.filePath();
		if (!ext || this.standIn || !path || ext.path !== path || ext.dpr !== this.dpr || ext.look !== inkLookKey() || ext.strokes !== strokes ||
			(strokes.length === ext.count ? ext.generation !== inlineInk.generation(path) : !addedAtEnd(ext, ext.count, strokes))) return;
		this.standIn = {
			path, pen: ext.pen, hl: ext.hl, at: ext.at, backing: ext.backing, dpr: ext.dpr, look: ext.look, strokes: ext.strokes,
			count: ext.count, generation: ext.generation, mark: null, shownMoves: ext.shownMoves, store: inlineInk.strokes(path), shows: null,
		};
		const head = heads.get(ext);
		if (head) heads.set(this.standIn, head);
		this.extentRaster = null;
	}

	function takeStandIn(this: InkOverlayPlugin, paintedDpr: number, backing: number): void {
		if (!ZOOM_STAND_IN_ENABLED) return;
		const above = this.cssScale >= 1;
		if (this.standIn) {
			if (above) this.dropStandIn();
			return;
		}
		if (this.frame.locked || paintedDpr !== this.dpr || (this.pinchHeld() && !this.previewPaperSettling)) return;
		const path = this.filePath();
		if (!path) return;
		const strokes = this.freeStrokes(path);
		const cam = this.lastPaintCam, from = this.committedBacking ?? 0;
		const fits = (at: { zoom: number }, atBacking: number) => standInFactorFits(((cam ?? at).zoom * backing) / (at.zoom * atBacking), above);
		const ext = this.extentRaster;
		if (ext) {
			if (!fits(ext.at, ext.backing)) return;
			this.extentToStandIn(strokes);
			if (this.standIn) return;
		}
		if (!cam || !fits(cam, from)) return;
		if (this.paintedPath !== path) return;
		if (this.committedBlank || !(from > 0) || this.committedCanvas.width === 0 || strokes.length === 0 || this.paintedStrokeCount !== strokes.length) return;
		if (this.damage?.isEmpty === false && this.paintedGeneration !== inlineInk.generation(path)) return;
		if (above && !extentRasterFits(this.committedCanvas.width, this.committedCanvas.height)) return;
		const copy = (src: HTMLCanvasElement): HTMLCanvasElement | null => {
			const c = this.committedCanvas.cloneNode(false) as HTMLCanvasElement;
			c.width = src.width;
			c.height = src.height;
			const ctx = c.getContext("2d");
			if (!ctx) return null;
			ctx.drawImage(src, 0, 0);
			return c;
		};
		const wantHl = !this.highlightPairDeferred && !this.highlightBlank;
		const pen = copy(this.committedCanvas), hl = wantHl ? copy(this.highlightCanvas) : null;
		if (!pen || (wantHl && !hl)) {
			for (const c of [pen, hl]) if (c) { c.width = 0; c.height = 0; }
			return;
		}
		const k = cam.zoom * from;
		this.standIn = {
			path, pen, hl, at: { ...cam }, backing: from, dpr: paintedDpr, look: inkLookKey(), strokes, count: strokes.length,
			generation: inlineInk.generation(path), mark: null, shownMoves: this.paintedShownMoves, store: inlineInk.strokes(path),
			shows: shownInCopy(this.inkShown, { x: cam.x, y: cam.y, width: pen.width / k, height: pen.height / k }, strokes),
		};
		heads.set(this.standIn, strokes.slice());
		this.standInSnapshots++;
	}

	function usableStandIn(this: InkOverlayPlugin, strokes: readonly InkStroke[], wholeFrame: boolean, cam: RasterCamera): NonNullable<InkOverlayPlugin["standIn"]> | null {
		const st = this.standIn;
		if (!st) return null;
		const path = this.filePath();
		const near = st.shownMoves !== this.shownMoves && movesUnderOnePixel(this, st.shownMoves, cam);
		if (path === st.path && st.dpr === this.dpr && st.look === inkLookKey() && (st.strokes === strokes || (near && inlineInk.strokes(path) === st.store && inlineInk.generation(path) === st.generation)) &&
			(strokes.length === st.count ? inlineInk.generation(path) === st.generation : addedAtEnd(st, st.count, strokes)) && (this.cssScale < 1 || standInCoversView(this, st, cam)) && !(st.hl && this.highlightPairDeferred) && !(this.pinchHeld() && !this.previewPaperSettling) &&
			standInFactorFits((cam.zoom * (this.committedBacking ?? 0)) / (st.at.zoom * st.backing), this.cssScale >= 1) &&
			(near || (wholeFrame && !this.inQueuedFrame) || st.shownMoves === this.shownMoves)) return st;
		this.dropStandIn();
		if (!wholeFrame && !this.retiring) {
			this.damage.addAll();
			this.scheduleRepaint("other");
		}
		return null;
	}

	function movesUnderOnePixel(plugin: InkOverlayPlugin, from: number, cam: RasterCamera): boolean {
		let sum = 0;
		for (let n = from + 1; n <= plugin.shownMoves; n++) {
			const e = plugin.shownSteps[n & 15]!;
			if (e.step !== n || e.bound === null) return false;
			sum += e.bound;
		}
		const k = cam.zoom * (plugin.committedCanvas.width / plugin.cssWidth);
		return Number.isFinite(k) && k > 0 && sum * k < 1;
	}

	function standInCoversView(plugin: InkOverlayPlugin, st: NonNullable<InkOverlayPlugin["standIn"]>, cam: RasterCamera): boolean {
		const ko = st.at.zoom * st.backing, kn = cam.zoom * (plugin.committedBacking ?? 0), canvas = plugin.committedCanvas;
		if (!(ko > 0) || !(kn > 0)) return false;
		return boxHolds(st.shows?.box ?? { x: st.at.x, y: st.at.y, width: st.pen.width / ko, height: st.pen.height / ko },
			{ x: cam.x, y: cam.y, width: canvas.width / kn, height: canvas.height / kn }, 1 / kn);
	}

	function dropStandIn(this: InkOverlayPlugin): void {
		if (this.standInRetryTimer) {
			this.winRef.clearTimeout(this.standInRetryTimer);
			this.standInRetryTimer = 0;
		}
		const st = this.standIn;
		if (!st) return;
		this.standIn = null;
		if (this.heldRaster?.src.pen === st.pen) this.takeDownHeldRaster();
		for (const c of [st.pen, st.hl]) {
			if (!c) continue;
			c.width = 0;
			c.height = 0;
		}
	}

	function retryStandInLater(this: InkOverlayPlugin): void {
		if (this.standInRetryTimer !== 0) return;
		this.standInRetryTimer = this.winRef.setTimeout(() => {
			this.standInRetryTimer = 0;
			if (!this.standIn || this.extentBuild || this.retiring) return;
			if (!this.extentPieceAllowed() || this.pinchPreview) { this.retryStandInLater(); return; }
			if (this.cssScale >= 1) {
				this.dropStandIn();
				this.damage.addAll();
				this.scheduleRepaint("other");
				return;
			}
			this.repaintOverStandIn();
		}, EXTENT_PIECE_RETRY_MS);
	}

	function repaintOverStandIn(this: InkOverlayPlugin): void {
		if (!this.standIn || this.retiring) return;
		this.damage.addAll();
		this.scheduleRepaint("other");
	}

	function copyFromStandIn(this: InkOverlayPlugin, st: NonNullable<InkOverlayPlugin["standIn"]>, cam: RasterCamera, rect: BBox | null, strokes: readonly InkStroke[],
		floor: ReturnType<typeof committedFloorFor>): boolean {
		const backing = this.committedBacking ?? 0;
		const kn = cam.zoom * backing, ko = st.at.zoom * st.backing;
		if (!(kn > 0) || !(ko > 0) || !Number.isFinite(kn / ko)) return false;
		const f = kn / ko, ox = (st.at.x - cam.x) * kn, oy = (st.at.y - cam.y) * kn;
		const cw = this.committedCanvas.width, ch = this.committedCanvas.height;
		let dx = 0, dy = 0, dw = cw, dh = ch;
		if (rect) {
			const x0 = Math.max(0, Math.floor((rect.x - cam.x) * kn + 1e-6)), y0 = Math.max(0, Math.floor((rect.y - cam.y) * kn + 1e-6));
			const x1 = Math.min(cw, Math.ceil((rect.x + rect.width - cam.x) * kn - 1e-6)), y1 = Math.min(ch, Math.ceil((rect.y + rect.height - cam.y) * kn - 1e-6));
			if (!(x1 > x0) || !(y1 > y0)) return true;
			dx = x0; dy = y0; dw = x1 - x0; dh = y1 - y0;
		}
		const added = strokes.length > st.count ? strokes.slice(st.count) : [];
		const layers: [CanvasRenderingContext2D, HTMLCanvasElement | null, InkStroke["tool"]][] = [[this.committedCtx, st.pen, "pen"]];
		if (!this.highlightPairDeferred) layers.push([this.highlightCtx, st.hl, "highlighter"]);
		for (const [ctx, src, tool] of layers) {
			ctx.save();
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.clearRect(dx, dy, dw, dh);
			ctx.beginPath();
			ctx.rect(dx, dy, dw, dh);
			ctx.clip();
			if (src) {
				ctx.imageSmoothingEnabled = true;
				ctx.imageSmoothingQuality = f < 1 ? "high" : "low";
				ctx.setTransform(f, 0, 0, f, ox, oy);
				ctx.drawImage(src, 0, 0);
			}
			if (added.length > 0) {
				ctx.setTransform(backing, 0, 0, backing, 0, 0);
				for (const s of added) if (s.tool === tool) drawStroke(ctx, cam, s, undefined, true, undefined, floor);
			}
			ctx.restore();
		}
		if (!rect) st.mark = this.standInMarkNow(cam, strokes);
		return true;
	}

	function standInMarkNow(this: InkOverlayPlugin, cam: RasterCamera, strokes: readonly InkStroke[]): StandInMark {
		const path = this.filePath();
		return { x: cam.x, y: cam.y, zoom: cam.zoom, backing: this.committedBacking ?? 0, dpr: this.dpr, w: this.committedCanvas.width,
			h: this.committedCanvas.height, hlDeferred: this.highlightPairDeferred, strokes, count: strokes.length,
			generation: path ? inlineInk.generation(path) : -1, shownMoves: this.shownMoves };
	}

	function standInMarkHolds(this: InkOverlayPlugin, mark: StandInMark, cam: RasterCamera, strokes: readonly InkStroke[]): boolean {
		const now = this.standInMarkNow(cam, strokes);
		return mark.x === now.x && mark.y === now.y && mark.zoom === now.zoom && mark.backing === now.backing && mark.dpr === now.dpr &&
			mark.w === now.w && mark.h === now.h && mark.hlDeferred === now.hlDeferred && mark.strokes === now.strokes &&
			mark.count === now.count && mark.generation === now.generation && mark.shownMoves === now.shownMoves;
	}

	function extentHoldsStore(this: InkOverlayPlugin, path: string): boolean {
		const ext = this.extentRaster;
		if (!ext || ext.path !== path) return false;
		const now = this.freeStrokes(path);
		return ext.strokes === now && ext.count === now.length && ext.generation === inlineInk.generation(path) && ext.look === inkLookKey();
	}

	function drawIntoExtent(this: InkOverlayPlugin, path: string, added: readonly InkStroke[]): void {
		const ext = this.extentRaster, now = this.freeStrokes(path);
		if (!ext || ext.path !== path || now !== ext.strokes || now.length !== ext.count + added.length) return;
		for (let i = 0; i < added.length; i++) {
			const s = added[i]!, b = s.bbox, w = ext.world;
			if (now[ext.count + i] !== s) return;
			if (!(b.x >= w.x0 && b.y >= w.y0 && b.x + b.width <= w.x1 && b.y + b.height <= w.y1)) return;
			if (s.tool === "highlighter" && !ext.hl) return;
		}
		const floor = committedFloorFor(ext.backing, ext.dpr);
		for (const s of added) {
			const ctx = (s.tool === "highlighter" ? ext.hl : ext.pen)?.getContext("2d");
			if (!ctx) {
				this.extentRaster = null;
				return;
			}
			ctx.setTransform(ext.backing, 0, 0, ext.backing, 0, 0);
			drawStroke(ctx, ext.at, s, undefined, true, undefined, floor);
		}
		const head = heads.get(ext);
		if (head && head.length === ext.count) head.push(...added);
		ext.count = now.length;
		ext.generation = inlineInk.generation(path);
	}

	function copyFromExtent(this: InkOverlayPlugin, ext: NonNullable<InkOverlayPlugin["extentRaster"]>, cam: RasterCamera, rect: BBox | null): boolean {
		const k = cam.zoom * ext.backing;
		const whole = (v: number) => Number.isFinite(v) && Math.abs(v - Math.round(v)) < 1 / 16;
		const mx = (cam.x - ext.cam0.x) * k, my = (cam.y - ext.cam0.y) * k;
		if (!whole(mx) || !whole(my)) return false;
		const offX = Math.round(mx) - ext.kx, offY = Math.round(my) - ext.ky;
		const cw = this.committedCanvas.width, ch = this.committedCanvas.height;
		let dx = 0, dy = 0, dw = cw, dh = ch;
		if (rect) {
			const x0 = Math.max(0, Math.floor((rect.x - cam.x) * k + 1e-6)), y0 = Math.max(0, Math.floor((rect.y - cam.y) * k + 1e-6));
			const x1 = Math.min(cw, Math.ceil((rect.x + rect.width - cam.x) * k - 1e-6)), y1 = Math.min(ch, Math.ceil((rect.y + rect.height - cam.y) * k - 1e-6));
			if (!(x1 > x0) || !(y1 > y0)) return true;
			dx = x0; dy = y0; dw = x1 - x0; dh = y1 - y0;
		}
		const layers: [CanvasRenderingContext2D, HTMLCanvasElement | null][] = [[this.committedCtx, ext.pen]];
		if (!this.highlightPairDeferred) layers.push([this.highlightCtx, ext.hl]);
		for (const [ctx, src] of layers) {
			ctx.save();
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.clearRect(dx, dy, dw, dh);
			if (src) ctx.drawImage(src, dx + offX, dy + offY, dw, dh, dx, dy, dw, dh);
			ctx.restore();
		}
		return true;
	}

export function installExtent(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		extentBuildAllowed,
		armExtentBuild,
		scheduleExtentPiece,
		extentPieceAllowed,
		extentBuildHolds,
		runExtentPiece,
		dropExtentBuild,
		usableExtent,
		extentHolds,
		extentToStandIn,
		takeStandIn,
		usableStandIn,
		dropStandIn,
		retryStandInLater,
		repaintOverStandIn,
		copyFromStandIn,
		standInMarkNow,
		standInMarkHolds,
		extentHoldsStore,
		drawIntoExtent,
		copyFromExtent,
	});
}
