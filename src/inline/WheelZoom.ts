export const WHEEL_ZOOM_K = 0.002;

export const TOUCHPAD_ZOOM_K = 0.005;

export const WHEEL_NOTCH_PX = 50;

export function wheelRunKind(deltaY: number, deltaMode: number): "wheel" | "touchpad" {
	return deltaMode !== 0 || Math.abs(deltaY) >= WHEEL_NOTCH_PX ? "wheel" : "touchpad";
}

export const WHEEL_ZOOM_QUIET_MS = 150;

export const WHEEL_ZOOM_LINE_PX = 16;

export const WHEEL_ZOOM_PAGE_PX = 400;

export type WheelZoomEvent = {
	deltaY: number;
	deltaMode: number;
	x: number;
	y: number;
	t: number;
};

export type WheelZoomStep = {
	phase: "start" | "move" | "end";
	ratio: number;
	centroid: { x: number; y: number };
};

export function wheelDeltaPx(deltaY: number, deltaMode: number): number {
	if (!Number.isFinite(deltaY)) return 0;
	if (deltaMode === 1) return deltaY * WHEEL_ZOOM_LINE_PX;
	if (deltaMode === 2) return deltaY * WHEEL_ZOOM_PAGE_PX;
	return deltaY;
}

export function wheelRatio(px: number, k: number = WHEEL_ZOOM_K): number {
	if (!Number.isFinite(px)) return 1;
	const r = Math.exp(-px * k);
	return Number.isFinite(r) && r > 0 ? r : 1;
}

export class WheelZoomRun {
	private live = false;
	private travelPx = 0;
	private anchor = { x: 0, y: 0 };
	private lastAt = 0;
	private kind: "wheel" | "touchpad" = "wheel";

	get isLive(): boolean {
		return this.live;
	}

	get runKind(): "wheel" | "touchpad" {
		return this.kind;
	}

	get ratio(): number {
		return this.live ? wheelRatio(this.travelPx, this.gain) : 1;
	}

	private get gain(): number {
		return this.kind === "touchpad" ? TOUCHPAD_ZOOM_K : WHEEL_ZOOM_K;
	}

	get centroid(): { x: number; y: number } {
		return { x: this.anchor.x, y: this.anchor.y };
	}

	feed(e: WheelZoomEvent): WheelZoomStep[] {
		const steps: WheelZoomStep[] = [];
		if (!this.live) {
			this.live = true;
			this.travelPx = 0;
			this.anchor = { x: e.x, y: e.y };
			this.kind = wheelRunKind(e.deltaY, e.deltaMode);
			steps.push({ phase: "start", ratio: 1, centroid: this.centroid });
		}
		this.lastAt = e.t;
		this.travelPx += wheelDeltaPx(e.deltaY, e.deltaMode);
		steps.push({ phase: "move", ratio: wheelRatio(this.travelPx, this.gain), centroid: this.centroid });
		return steps;
	}

	endIfQuiet(now: number): WheelZoomStep | null {
		if (!this.live) return null;
		if (now - this.lastAt < WHEEL_ZOOM_QUIET_MS) return null;
		const step: WheelZoomStep = { phase: "end", ratio: 1, centroid: this.centroid };
		this.live = false;
		this.travelPx = 0;
		return step;
	}

	cancel(): void {
		this.live = false;
		this.travelPx = 0;
	}
}
