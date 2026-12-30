import { countPaintedPixels } from "../diag/Raster";
import { diagnosticsEnabled } from "../diag/DiagSwitch";

export const RASTER_PROBE_SCALE = 1.21;
const REPS = 5;
const STOP_UNDER_MS = 10;
const TIMER_BUDGET_MS = 50;

interface RasterProbeResult { scaled: number[]; unscaled: number[]; width: number; height: number; dpr: number }

let armed = false;
let result: RasterProbeResult | null = null;

type IdleWindow = Window & { requestIdleCallback?: (cb: (deadline: IdleDeadline) => void, o?: { timeout: number }) => number };

export function armRasterProbe(win: Window, pane: Pick<HTMLElement, "clientWidth" | "clientHeight">): void {
	if (armed || !diagnosticsEnabled()) return;
	armed = true;
	const cssWidth = pane.clientWidth, cssHeight = pane.clientHeight;
	const w = win as IdleWindow;
	const run = (deadline?: IdleDeadline) => {
		try {
			result = measureRaster(win, cssWidth, cssHeight, deadline);
		} catch {
			result = null;
		}
	};
	if (w.requestIdleCallback) w.requestIdleCallback(run, { timeout: 2000 });
	else win.setTimeout(() => run(), 50);
}

function measureRaster(win: Window, cssWidth: number, cssHeight: number, deadline?: IdleDeadline): RasterProbeResult {
	const now = () => win.performance?.now() ?? Date.now();
	const start = now();
	const remaining = () => deadline ? deadline.timeRemaining() : TIMER_BUDGET_MS - (now() - start);
	const dpr = win.devicePixelRatio || 1;
	const width = Math.max(0, Math.round(cssWidth * dpr)), height = Math.max(0, Math.round(cssHeight * dpr));
	const out: RasterProbeResult = { scaled: [], unscaled: [], width, height, dpr };
	if (width === 0 || height === 0) return out;
	const source = createEl("canvas"), scratch = createEl("canvas");
	source.width = scratch.width = width;
	source.height = scratch.height = height;
	const src = source.getContext("2d"), dst = scratch.getContext("2d");
	if (!src || !dst) return out;
	src.fillStyle = "#808080";
	src.fillRect(0, 0, width, height);
	src.fillStyle = "#202020";
	for (let x = 0; x < width; x += 16) src.fillRect(x, 0, 1, height);
	const draw = (k: number): number => {
		const t0 = now();
		dst.setTransform(k, 0, 0, k, 0, 0);
		dst.drawImage(source, 0, 0);
		dst.setTransform(1, 0, 0, 1, 0, 0);
		countPaintedPixels(dst, 0, 0, 1, 1, 1);
		return now() - t0;
	};
	for (let rep = 0; rep < REPS; rep++) {
		if (remaining() < STOP_UNDER_MS) break;
		out.scaled.push(draw(RASTER_PROBE_SCALE));
		if (remaining() < STOP_UNDER_MS) break;
		out.unscaled.push(draw(1));
	}
	source.width = source.height = scratch.width = scratch.height = 0;
	return out;
}

function median(xs: number[]): number {
	const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
	return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function stat(xs: number[]): string {
	return xs.length ? `${median(xs).toFixed(2)}/${Math.max(...xs).toFixed(2)}` : "-/-";
}

export function rasterProbeLine(): string {
	if (!result && !armed && !diagnosticsEnabled()) return "raster probe: not run (recording is off: run 'Diagnostics: begin recording', then zoom)";
	if (!result) return "raster probe: not run (zoom once first)";
	const r = result;
	return `raster probe: scaled ${stat(r.scaled)} ms k ${RASTER_PROBE_SCALE}, unscaled ${stat(r.unscaled)} ms, reps ${r.scaled.length}, pane ${r.width}x${r.height} px, dpr ${r.dpr}`;
}

export function resetRasterProbe(): void {
	armed = false;
	result = null;
}
