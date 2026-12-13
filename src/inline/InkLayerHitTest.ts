/** No pen hover sample for this long, with no pen down, ends a pen's hover hit test on the ink layer. */
export const HOVER_HIT_END_MS = 250;
/** How often a hover past its end looks again while a pen is down in another pane. */
export const HOVER_HIT_PEN_DOWN_POLL_MS = 50;

export interface InkLayerHitTestHost {
	win(): Window;
	/** A claimed pen stroke is live in some pane; a finger's or a mouse's stroke does not count. */
	anyPenDown(): boolean;
}

/** The one writer of the ink layer's hit test: on while a claimed pen stroke is live or a pen hovers, off while a down runs. */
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

	/** The router's claim edge for a pen stroke. */
	claimed(live: boolean): void {
		this.claim = live;
		if (!live && this.timer === null) this.check();
		this.apply();
	}

	/** A hover sample; only a pen's counts. */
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

	/** The pen's leave, or a pointer this pane paints no ring for: the hover ends now. */
	ended(): void {
		this.stop();
		if (!this.hover) return;
		this.hover = false;
		this.apply();
	}

	/** Runs a down with the layer off, so its hit tests find the note; after it, the layer reads claim and hover as they stand then. */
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
		// A copy on the app window, which outlives a popout and its timers.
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
			// A closed window's timer is gone already.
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
