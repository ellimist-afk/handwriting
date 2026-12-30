import type { CameraState } from "../camera/coordinates";
import { getInkColorHex } from "../ink/InkColor";
import { bboxHitsCircle, splitStrokeByCircle, strokeHitsCircle, strokesHitByCircle } from "../ink/Eraser";
import { DEFAULT_PEN, HIGHLIGHTER_ALPHA, HIGHLIGHTER_PEN, shapeFor, type PenStyle } from "../ink/PenStyle";
import { observeStrokeMax, strokeGain } from "../ink/PressureGain";
import { newStrokeId, type InkStroke, type InkTool } from "../ink/Stroke";
import { coarseGridFor, StrokeBuilder } from "../ink/StrokeBuilder";
import { widestHalfWidth } from "../ink/StrokeRenderer";
import { strokeWidthPolicy, type StrokeWidthMode } from "../ink/StrokeWidth";
import { WetInkRenderer } from "../ink/WetInkRenderer";
import { editorInfoField } from "obsidian";
import type { PenSample } from "../input/PointerRouter";
import type { InkOp } from "../inline/InkHistory";
import { eraserWholeStrokes, getInkSizeMult, inlineEraserRadiusPx, inlineTool } from "../inline/InkOverlayToolState";
import { normalizeInlinePenPressure } from "../inline/PenPressure";
import { visualToNote } from "../inline/ZoomScale";
import type { PageData } from "../model/PageData";
import type { BlockLayout } from "./BlockEmbed";
import { blockHitHeld, blockRect, viewOfBlock, type BlockHit, type BlockPenSurface } from "./BlockHits";
import { inlineInk, instances } from "../inline/InkOverlayRegistry";
import { beginBlockContact, blockEraseOp, blockPenClosed, blockReadRefusedNow, blockStep, mayWriteBlock, changeBlockStrokes, endBlockContact, eraseInto, liveBlockPage, showBlockStrokes } from "./BlockInkSession";

export interface BlockContactEvent {
	clientX: number;
	clientY: number;
	pointerType: string;
}

interface Ink {
	kind: "ink";
	tool: InkTool;
	style: PenStyle;
	builder: StrokeBuilder;
	wet: WetInkRenderer | null;
	gain: number;
	rawMax: number;
	pen: boolean;
	mouse: boolean;
}

interface Erase {
	kind: "erase";
	radius: number;
	whole: boolean;
	before: InkStroke[];
	strokes: InkStroke[];
	sources: Map<string, string>;
	frame: { w: number; h: number };
}

function onShown(s: InkStroke, f: Erase["frame"], p: { x: number; y: number }, r: number): boolean {
	const shape = shapeFor(s.tool === "highlighter", s.pressureProfile);
	const out = widestHalfWidth(strokeWidthPolicy({ color: s.color, baseWidth: s.width, ...shape }, s.widthMode).style);
	return s.points.some((b, i) => {
		const a = s.points[Math.max(0, i - 1)]!;
		let from = 0, to = 1;
		for (const [q, d, end] of [[a.x, b.x - a.x, f.w], [a.y, b.y - a.y, f.h]] as const) {
			const over = (-out - q) / d, under = (end + out - q) / d;
			from = Math.max(from, Math.min(over, under));
			to = Math.min(to, Math.max(over, under));
		}
		const at = (t: number): typeof a => ({ ...a, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
		return from <= to && strokeHitsCircle({ ...s, points: [at(from), at(to)] }, p.x, p.y, r);
	});
}

interface Refused {
	kind: "refused";
}

export function followBlockContact(hit: BlockHit): BlockHit {
	const file = hit.sourcePath && viewOfBlock(hit)?.state?.field(editorInfoField, false)?.file;
	return file && file.path === hit.sourcePath ? { ...hit, get sourcePath() { return file.path; } } : hit;
}

export class BlockPenContact {
	private ended = false;
	private lost = false;

	loseBlock(): void {
		this.lost = true;
		if (this.work.kind === "erase") this.cancel();
	}

	private constructor(
		readonly pageId: string,
		private readonly base: PageData,
		private readonly surface: BlockPenSurface,
		private readonly layout: BlockLayout,
		private offset: { x: number; y: number },
		private readonly work: Ink | Erase | Refused,
		readonly hit: BlockHit,
		private readonly note?: (strokes: InkStroke[]) => InkOp | null
	) {
		if (work.kind === "refused") this.ended = true;
		else beginBlockContact(pageId);
	}

	private end(): void {
		if (this.ended) return;
		this.ended = true;
		this.surface.dry?.();
		endBlockContact(this.pageId);
	}

	static start(hit: BlockHit, sample: PenSample, ev: BlockContactEvent, cssScale: number, erase: boolean): BlockPenContact | null {
		const surface = hit.pen;
		if (!surface) return null;
		const span = surface.span?.() ?? null;
		const drawn = hit.layout();
		if (!drawn || !(drawn.cam.zoom > 0)) return null;
		const layout: BlockLayout = { ...drawn, ...(span ?? {}) };
		if (blockPenClosed(hit.pageId) || !blockHitHeld(hit) || blockReadRefusedNow(hit.pageId)) {
			return new BlockPenContact(hit.pageId, surface.page(), surface, layout, { x: 0, y: 0 }, { kind: "refused" }, followBlockContact(hit));
		}
		const rect = blockRect(hit);
		const offset = {
			x: sample.x - visualToNote(ev.clientX - rect.left, cssScale),
			y: sample.y - visualToNote(ev.clientY - rect.top, cssScale),
		};
		const page = surface.page();
		const source = hit.sourcePath;
		const view = viewOfBlock(hit);
		const overlay = source && !erase ? [...instances].find((o) => o.view === view && o.filePath() === source) : undefined;
		const file = overlay?.view.state?.field(editorInfoField, false)?.file;
		const origin = overlay?.camera.screenToWorld(offset.x, offset.y);
		const zoom = overlay?.camera.snapshot.zoom;
		const identity = overlay && source ? inlineInk.captureHistoryIdentity(source) : undefined;
		const note = (strokes: InkStroke[]): InkOp | null => {
			if (!overlay || !origin || !zoom || !identity) return null;
			const current = overlay.view.state?.field(editorInfoField, false)?.file;
			if (file && current !== file) return null;
			const path = inlineInk.pathForHistoryIdentity(identity) ?? file?.path;
			if (!path || overlay.filePath() !== path || inlineInk.isHeldReadOnly(path) || inlineInk.isDamagedLocked(path)) return null;
			const k = layout.cam.zoom / zoom;
			const placed = strokes.map((s) => ({
				...s,
				points: s.points.map((p) => ({ ...p, x: origin.x + p.x * k, y: origin.y + p.y * k })),
				width: s.width * k,
				bbox: { x: origin.x + s.bbox.x * k, y: origin.y + s.bbox.y * k, width: s.bbox.width * k, height: s.bbox.height * k },
			}));
			overlay.anchorNewInk(path, placed);
			inlineInk.commitGesture(path, placed);
			overlay.indexDirty = true;
			overlay.updateHandwritingPageClass();
			overlay.scheduleRepaint();
			overlay.repaintPath(path);
			return { type: "add", path, strokes: placed, historyIdentity: inlineInk.captureHistoryIdentity(path) };
		};
		if (erase) {
			const work: Erase = {
				kind: "erase",
				radius: visualToNote(inlineEraserRadiusPx, cssScale) / layout.cam.zoom,
				whole: eraserWholeStrokes,
				before: page.strokes.slice(),
				strokes: page.strokes.slice(),
				sources: new Map(),
				frame: { w: layout.cssWidth / layout.cam.zoom, h: layout.cssHeight / layout.cam.zoom },
			};
			const c = new BlockPenContact(hit.pageId, page, surface, layout, offset, work, followBlockContact(hit), note);
			c.move([sample]);
			return c;
		}
		const fromMouse = ev.pointerType === "mouse";
		const fromFinger = ev.pointerType === "touch";
		const tool = inlineTool;
		const style: PenStyle = { ...(tool === "highlighter" ? HIGHLIGHTER_PEN : DEFAULT_PEN) };
		style.baseWidth = (tool === "highlighter" ? HIGHLIGHTER_PEN.baseWidth : DEFAULT_PEN.baseWidth) * getInkSizeMult(tool);
		style.color = getInkColorHex(tool);
		const widthMode: StrokeWidthMode | undefined = fromFinger ? "uniform" : undefined;
		const policy = strokeWidthPolicy(style, widthMode);
		const builder = new StrokeBuilder(tool, policy.style.color, policy.style.baseWidth, undefined, fromMouse ? "mouse" : undefined, widthMode);
		const dpr = surface.dpr();
		builder.start(sample.timestamp, fromMouse ? undefined : coarseGridFor("note", ev.pointerType, dpr, dpr * cssScale * layout.cam.zoom));
		const canvas = surface.wet(layout.reach);
		let wet: WetInkRenderer | null = null;
		if (canvas?.getContext("2d")) {
			canvas.style.opacity = tool === "highlighter" ? String(HIGHLIGHTER_ALPHA) : "1";
			wet = new WetInkRenderer(canvas, false);
			wet.applyDpr(surface.wetBacking?.() ?? dpr);
			wet.shape = policy.shapeWidth && !fromMouse;
		}
		const work: Ink = {
			kind: "ink",
			tool,
			style: policy.style,
			builder,
			wet,
			gain: fromMouse || fromFinger ? 1 : strokeGain(),
			rawMax: 0,
			pen: !fromMouse && !fromFinger,
			mouse: fromMouse,
		};
		const c = new BlockPenContact(hit.pageId, page, surface, layout, offset, work, followBlockContact(hit), note);
		const p = c.toBlock(sample);
		const point = builder.add(p.x, p.y, c.pressure(sample.pressure), sample.timestamp, sample.tiltX, sample.tiltY);
		if (point) wet?.beginStroke(point, policy.style, tool === "highlighter", builder.resolvedPressureProfile);
		return c;
	}

	get kind(): "ink" | "erase" | "refused" {
		return this.work.kind;
	}

	get holdsCopy(): boolean {
		return this.work.kind === "erase";
	}

	private get cam(): CameraState {
		return { x: 0, y: 0, zoom: this.layout.cam.zoom };
	}

	toBlock(s: { x: number; y: number }): { x: number; y: number } {
		const zoom = this.layout.cam.zoom;
		return { x: (s.x - this.offset.x) / zoom, y: (s.y - this.offset.y) / zoom };
	}

	private pressure(raw: number): number {
		const w = this.work;
		if (w.kind !== "ink") return raw;
		if (Number.isFinite(raw) && raw > w.rawMax) w.rawMax = raw;
		return normalizeInlinePenPressure(raw * w.gain);
	}

	move(samples: readonly PenSample[]): void {
		if (this.ended) return;
		const w = this.work;
		if (w.kind === "erase") {
			let changed = false;
			for (const s of samples) changed = this.eraseAt(this.toBlock(s)) || changed;
			if (changed) showBlockStrokes(this.pageId, this.base, w.strokes);
			return;
		}
		if (w.kind !== "ink") return;
		for (const s of samples) {
			const p = this.toBlock(s);
			const point = w.builder.add(p.x, p.y, this.pressure(s.pressure), s.timestamp, s.tiltX, s.tiltY);
			if (point) w.wet?.appendPoint(this.cam, w.style, point);
		}
	}

	moveFrom(place: { left: number; top: number }, layer: { left: number; top: number }, k: number, samples: readonly PenSample[]): void {
		this.offset = { x: visualToNote(place.left - layer.left, k), y: visualToNote(place.top - layer.top, k) };
		this.move(samples);
	}

	private eraseAt(p: { x: number; y: number }): boolean {
		const w = this.work as Erase, r = w.radius, f = w.frame;
		if (!bboxHitsCircle({ x: 0, y: 0, width: f.w, height: f.h }, p.x, p.y, r)) return false;
		const hits = new Set(strokesHitByCircle(w.strokes, p.x, p.y, r));
		if (hits.size > 0 && (p.x < r || p.y < r || p.x > f.w - r || p.y > f.h - r)) {
			for (const s of w.strokes) if (hits.has(s.id) && !onShown(s, f, p, r)) hits.delete(s.id);
		}
		if (hits.size === 0) return false;
		const next: InkStroke[] = [];
		for (const s of w.strokes) {
			if (!hits.has(s.id)) next.push(s);
			else if (!w.whole) {
				for (const piece of splitStrokeByCircle(s, p.x, p.y, w.radius, newStrokeId)) {
					if (piece !== s) w.sources.set(piece.id, w.sources.get(s.id) ?? s.id);
					next.push(piece);
				}
			}
		}
		w.strokes = next;
		return true;
	}

	private rowUnits(): number {
		const f = this.surface.fontZoom();
		return this.layout.rowPx / (Number.isFinite(f) && f > 0 ? f : 1);
	}

	lift(): InkOp | null {
		if (this.ended) return null;
		try {
			return this.commit();
		} finally {
			this.end();
		}
	}

	private commit(): InkOp | null {
		const w = this.work;
		if (w.kind === "refused") return null;
		const cap = this.surface.cap?.() ?? this.layout.cap;
		const scaled = this.layout.cam.zoom < this.surface.fontZoom() * (1 - 1e-6);
		if (w.kind === "erase") {
			const op = blockEraseOp(this.pageId, w.before, w.strokes, w.sources);
			if (!op) return null;
			if (!this.lost && changeBlockStrokes(this.pageId, (list) => eraseInto(list, op), this.base, this.rowUnits(), cap, this.hit.sourcePath, scaled)) {
				return blockStep(op, this.hit.sourcePath);
			}
			showBlockStrokes(this.pageId, this.base, (liveBlockPage(this.pageId) ?? this.base).strokes);
			return null;
		}
		if (w.pen) observeStrokeMax(w.rawMax);
		if (!w.mouse) w.builder.flushRaw();
		const strokes = w.builder.finishReleaseFiltered();
		const saved = !this.lost && strokes.length > 0 ? changeBlockStrokes(this.pageId, (list) => [...list, ...strokes], this.base, this.rowUnits(), cap, this.hit.sourcePath, scaled) : null;
		this.clearWet();
		if (saved) return blockStep({ type: "add", path: this.pageId, pageId: this.pageId, strokes }, this.hit.sourcePath);
		if (strokes.length && (this.lost || !mayWriteBlock(this.pageId, this.hit.sourcePath))) return this.note?.(strokes) ?? null;
		return null;
	}

	cancel(): void {
		if (this.ended) return;
		const w = this.work;
		if (w.kind === "erase") showBlockStrokes(this.pageId, this.base, (liveBlockPage(this.pageId) ?? this.base).strokes);
		else this.clearWet();
		this.end();
	}

	private clearWet(): void {
		const w = this.work;
		if (w.kind !== "ink" || !w.wet) return;
		w.wet.clearStroke(Math.max(this.layout.cssWidth, this.layout.reach), this.layout.cssHeight);
	}
}
