import { countPaintedPixels } from "../diag/Raster";

export const PURGE_PROBE_INTERVAL_MS = 300;

export const PURGE_SENTINEL_ALPHA = 1 / 255;

export const PURGE_SENTINEL_CSS = 2;

export function paintPurgeSentinel(ctx: CanvasRenderingContext2D): void {
	ctx.save();
	ctx.globalCompositeOperation = "source-over";
	ctx.globalAlpha = PURGE_SENTINEL_ALPHA;
	ctx.fillStyle = "#000000";
	ctx.clearRect(0, 0, PURGE_SENTINEL_CSS, PURGE_SENTINEL_CSS);
	ctx.fillRect(0, 0, PURGE_SENTINEL_CSS, PURGE_SENTINEL_CSS);
	ctx.restore();
}

export function readPurgeSentinel(ctx: CanvasRenderingContext2D): number {
	return countPaintedPixels(ctx, 0, 0, 1, 1, 1);
}

export function purgeDetected(painted: number): boolean {
	return painted === 0;
}

export function purgeProbeArmed(mobile: boolean, recording: boolean): boolean {
	return mobile && recording;
}

export interface PurgeProbeGate {
	armed: boolean;
	scrollRepaint: boolean;
	foundWork: boolean;
	strokeOwnsFrame: boolean;
	noteHasInk: boolean;
	now: number;
	lastProbe: number;
}

export function purgeProbeDue(g: PurgeProbeGate): boolean {
	if (!g.armed) return false;
	if (!g.scrollRepaint) return false;
	if (g.foundWork) return false;
	if (g.strokeOwnsFrame) return false;
	if (!g.noteHasInk) return false;
	return g.now - g.lastProbe >= PURGE_PROBE_INTERVAL_MS;
}
