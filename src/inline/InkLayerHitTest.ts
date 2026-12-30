export const HOVER_HIT_END_MS = 250;
export const HOVER_HIT_PEN_DOWN_POLL_MS = 50;

export interface InkLayerHitTestHost {
	win(): Window;
	anyPenDown(): boolean;
}

export class InkLayerHitTest {
	private claim = false;
	private hover = false;
	private off = false;
	private lastPenAt = 0;
	private timer: number | null = null;
	private timerWin: Window | null = null;
	private backstop: number | null = null;
	private seq = 0;
	private written: boolean | null = null;

	constructor(
		private readonly layer: HTMLElement,
		private readonly host: InkLayerHitTestHost
	) {}

	claimed(live: boolean): void {
		this.claim = live;
		if (!live && this.timer === null) this.check();
		this.apply();
	}

	hovered(pointerType?: string): void {
		if (pointerType !== "pen") return;
		this.lastPenAt = performance.now();
		if (this.timer !== null && this.timerWin !== this.host.win()) this.stop();
		if (!this.hover) {
			this.hover = true;
			this.apply();
		}
		if (this.timer === null && !this.claim) this.arm(HOVER_HIT_END_MS);
	}

	ended(): void {
		this.stop();
		if (!this.hover) return;
		this.hover = false;
		this.apply();
	}

	offDuring(run: () => void): void {
		this.off = true;
		this.apply();
		try {
			run();
		} finally {
			this.off = false;
			this.apply();
		}
	}

	private arm(ms: number): void {
		const win = this.host.win();
		const seq = ++this.seq;
		const fire = (): void => {
			if (seq !== this.seq) return;
			this.stop();
			this.check();
			this.apply();
		};
		this.timerWin = win;
		this.timer = win.setTimeout(fire, ms);
		if (win !== window) this.backstop = window.setTimeout(fire, ms);
	}

	private stop(): void {
		this.seq++;
		if (this.backstop !== null) window.clearTimeout(this.backstop);
		this.backstop = null;
		if (this.timer === null) return;
		try {
			this.timerWin?.clearTimeout(this.timer);
		} catch {
			/* empty */
		}
		this.timer = null;
	}

	private check(): void {
		if (!this.hover || this.claim) return;
		const rest = this.lastPenAt + HOVER_HIT_END_MS - performance.now();
		if (rest > 0) this.arm(rest);
		else if (this.host.anyPenDown()) this.arm(HOVER_HIT_PEN_DOWN_POLL_MS);
		else this.hover = false;
	}

	private apply(): void {
		const on = !this.off && (this.claim || this.hover);
		if (on === this.written) return;
		this.written = on;
		this.layer.setCssStyles({ pointerEvents: on ? "auto" : "none" });
	}
}
