import type { PressureProfile, StrokeWidthMode } from "./StrokeWidth";

export interface InkPoint {
	x: number;
	y: number;
	pressure: number;
	t: number;
	tiltX?: number;
	tiltY?: number;
}

export interface BBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

export type InkTool = "pen" | "highlighter";

export interface InkStroke {
	id: string;
	tool: InkTool;
	color: string;
	width: number;
	points: InkPoint[];
	bbox: BBox;
	createdAt: number;
	widthMode?: StrokeWidthMode;
	pressureProfile?: PressureProfile;
	pressureSensitivity?: "on" | "off";
	gen?: number;
	device?: "mouse";
	page?: number;
	lineAnchor?: LineAnchor;
}

export interface LineAnchor {
	line: number;
	top: number;
	y: number;
	key: number;
	width: number;
	fontPx: number;
	above?: number;
	kept?: readonly KeptAnchor[];
}

export type KeptAnchor = Readonly<Omit<LineAnchor, "kept" | "above"> & { above: number }>;

export const KEPT_ANCHORS_MAX = 2;

export function ownAnchor(a: LineAnchor): LineAnchor {
	const out: LineAnchor = { line: a.line, top: a.top, y: a.y, key: a.key, width: a.width, fontPx: a.fontPx };
	if (a.above !== undefined) out.above = a.above;
	return out;
}

const takenOff = new WeakMap<LineAnchor, readonly KeptAnchor[]>();

export function keptBefore(a: LineAnchor): readonly KeptAnchor[] {
	return a.kept ?? takenOff.get(a) ?? [];
}

export function translatedAnchor(a: LineAnchor, dy: number): LineAnchor {
	const out = { ...ownAnchor(a), y: a.y + dy };
	takenOff.set(out, keptBefore(a));
	return out;
}

export function scaledAnchor(a: LineAnchor, k: number): LineAnchor {
	return { ...ownAnchor(a), top: a.top * k, y: a.y * k };
}

const unsettledAnchors = new Set<{ fold(): void }>();

export function holdLineAnchors(holder: { fold(): void }): void {
	unsettledAnchors.add(holder);
}

export function releaseLineAnchors(holder: { fold(): void }): void {
	unsettledAnchors.delete(holder);
}

export function settleLineAnchors(): void {
	for (const holder of unsettledAnchors) holder.fold();
}

export function pieceAnchor(parent: InkStroke, piece: InkStroke): LineAnchor | undefined {
	const a = parent.lineAnchor;
	return a ? { ...ownAnchor(a), y: a.y + (piece.bbox.y - parent.bbox.y) } : undefined;
}

export function computeBBox(points: InkPoint[], padWorld: number): BBox {
	if (points.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const p of points) {
		if (p.x < minX) minX = p.x;
		if (p.y < minY) minY = p.y;
		if (p.x > maxX) maxX = p.x;
		if (p.y > maxY) maxY = p.y;
	}
	return {
		x: minX - padWorld,
		y: minY - padWorld,
		width: maxX - minX + padWorld * 2,
		height: maxY - minY + padWorld * 2,
	};
}

let counter = 0;
export function newStrokeId(): string {
	try {
		return crypto.randomUUID();
	} catch {
		return `stroke-${Date.now()}-${counter++}`;
	}
}

export const STROKE_GEN = 1;

export function isStrokeGen(gen: unknown): gen is number {
	return typeof gen === "number" && Number.isInteger(gen) && gen >= 1;
}

export function isNewInk(stroke: Readonly<Pick<InkStroke, "gen">>): boolean {
	return isStrokeGen(stroke.gen);
}
