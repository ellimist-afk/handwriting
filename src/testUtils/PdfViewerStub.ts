/** A pdf pane whose viewer steps synthetic ctrl+wheels as the measured pdf viewer does: small wheels by a floored factor, others by whole 1.1 ticks. */

/** Under node the test installs the WheelEvent and HTMLElement shims and hands in its timers. */
const asEl = <T extends object>(o: T): T => Object.setPrototypeOf(o, HTMLElement.prototype) as T;

/** The timers the pane's window runs on: the test's own, so its fake clock drives them. */
export interface StubTimers {
	setTimeout(fn: () => void, ms: number): number;
	clearTimeout(id: number): void;
}

/** The bridge reads --scale-factor: the viewer's scale x 96/72. */
export const SCALE_FACTOR = 96 / 72;
export const STUB_PANE = { w: 800, h: 600 };
export const STUB_PAGE = { w: 1000, h: 1500 };

const clamp = (s: number): number => Math.min(Math.max(s, 0.1), 10);
const r6 = (x: number): number => Math.round(x * 1e6) / 1e6;

/** n whole ticks from scale s: x1.1 rounded up to 0.1 in, /1.1 rounded down to 0.1 out. */
export function tickStep(s: number, n: number): number {
	const f = n > 0 ? 1.1 : 1 / 1.1;
	const round = n > 0 ? Math.ceil : Math.floor;
	for (let i = 0; i < Math.abs(n); i++) s = round(r6(10 * Number((s * f).toFixed(2)))) / 10;
	return clamp(r6(s));
}

export type Road = "pinch" | "ticks";

export interface StubWheel {
	deltaY: number;
	clientX: number;
	clientY: number;
	road: Road;
	before: number;
	after: number;
	/** Frames painted before this wheel since the pane was made. */
	frame: number;
}

export class PdfViewerStub {
	/** The viewer's own scale (1 = 100%). */
	scale = 3;
	/** Tick fraction carried to the next tick wheel. */
	ticks = 0;
	/** Factor carried to the next small wheel. */
	factor = 1;
	/** false = this viewer has no small-wheel road; every wheel goes by ticks. */
	smallRoad = true;
	wheels: StubWheel[] = [];
	styles: Record<string, string> = {};
	/** Scale at each painted frame. */
	frames: number[] = [];
	sx = 0;
	sy = 0;
	readonly el: HTMLElement;
	private readonly timers: StubTimers;
	private preview = 1;
	private origin = { x: 0, y: 0 };
	private handlers = new Map<string, (e: unknown) => void>();
	/** The window's capture listeners, by type. */
	readonly winHandlers = new Map<string, (e: unknown) => void>();
	/** The page element, the target a contact in the pane lands on. */
	readonly pageEl: HTMLElement;

	/** What the bridge reads. */
	read = (): number | null => this.scale * SCALE_FACTOR;

	/** Where the page sits in the viewport: centred while narrower than the pane. */
	pageRect(): { left: number; top: number; right: number; bottom: number } {
		const w = STUB_PAGE.w * this.scale;
		const h = STUB_PAGE.h * this.scale;
		const left = Math.max(0, (STUB_PANE.w - w) / 2) - this.sx;
		const top = Math.max(0, (STUB_PANE.h - h) / 2) - this.sy;
		return { left, top, right: left + w, bottom: top + h };
	}

	/** Scroll room: the content's box, shrunk by a preview transform about its origin. */
	private maxScroll(): { x: number; y: number } {
		const w = STUB_PAGE.w * this.scale;
		const h = STUB_PAGE.h * this.scale;
		const right = this.origin.x + (w - this.origin.x) * this.preview;
		const bottom = this.origin.y + (h - this.origin.y) * this.preview;
		return { x: Math.max(0, right - STUB_PANE.w), y: Math.max(0, bottom - STUB_PANE.h) };
	}

	private clampScroll(): void {
		const m = this.maxScroll();
		this.sx = Math.min(Math.max(0, this.sx), m.x);
		this.sy = Math.min(Math.max(0, this.sy), m.y);
	}

	/** One wheel through the viewer's two roads. */
	wheel(deltaY: number): Road {
		const f = Math.exp(-deltaY / 100);
		if (this.smallRoad && Math.abs(f - 1) < 0.05) {
			if (f === 1) return "pinch";
			if ((this.factor > 1 && f < 1) || (this.factor < 1 && f > 1)) this.factor = 1;
			const a = Math.floor(this.scale * f * this.factor * 100) / (100 * this.scale);
			this.factor = f / a;
			if (a > 0 && a !== 1) this.scale = r6(clamp(Math.floor(this.scale * a * 100 + 0.5) / 100));
			this.clampScroll();
			return "pinch";
		}
		const t = -deltaY / 30;
		if ((this.ticks > 0 && t < 0) || (this.ticks < 0 && t > 0)) this.ticks = 0;
		this.ticks += t;
		const whole = Math.trunc(this.ticks);
		this.ticks -= whole;
		if (whole !== 0) this.scale = tickStep(this.scale, whole);
		this.clampScroll();
		return "ticks";
	}

	constructor(timers: StubTimers) {
		this.timers = timers;
		const content = asEl({
			setCssStyles: (s: Record<string, string>) => {
				Object.assign(this.styles, s);
				const m = /scale\(([\d.]+)\)/.exec(this.styles["transform"] ?? "");
				this.preview = m ? Number(m[1]) : 1;
				const o = /([\d.-]+)px ([\d.-]+)px/.exec(this.styles["transformOrigin"] ?? "");
				this.origin = o ? { x: Number(o[1]), y: Number(o[2]) } : { x: 0, y: 0 };
				this.clampScroll();
			},
		});
		const page = asEl({
			getAttribute: () => "1",
			getBoundingClientRect: () => this.pageRect(),
		});
		this.pageEl = page as unknown as HTMLElement;
		const paint = (fn: (now: number) => void): number =>
			this.timers.setTimeout(() => {
				this.frames.push(this.scale);
				fn(Date.now());
			}, 16);
		const el = asEl({
			addEventListener: (type: string, fn: (e: unknown) => void) => this.handlers.set(type, fn),
			removeEventListener: (type: string) => this.handlers.delete(type),
			querySelector: (sel: string) => (sel.includes("pdfViewer") ? content : page),
			querySelectorAll: () => [page],
			contains: (n: unknown) => n === this.el || n === content || n === page,
			getBoundingClientRect: () => ({ left: 0, top: 0, width: STUB_PANE.w, height: STUB_PANE.h }),
			createDiv: () => ({ setCssStyles: () => {}, remove: () => {} }),
			dispatchEvent: (e: { ctrlKey?: boolean; deltaY?: number; clientX?: number; clientY?: number }) => {
				if (e.ctrlKey && typeof e.deltaY === "number") {
					const before = this.scale;
					const road = this.wheel(e.deltaY);
					this.wheels.push({ deltaY: e.deltaY, clientX: e.clientX ?? 0, clientY: e.clientY ?? 0, road, before, after: this.scale, frame: this.frames.length });
				}
				return true;
			},
			ownerDocument: {
				defaultView: {
					setTimeout: (fn: () => void, ms: number) => this.timers.setTimeout(fn, ms),
					clearTimeout: (id: number) => this.timers.clearTimeout(id),
					requestAnimationFrame: paint,
					cancelAnimationFrame: (id: number) => this.timers.clearTimeout(id),
					addEventListener: (type: string, fn: (e: unknown) => void) => this.winHandlers.set(type, fn),
					removeEventListener: (type: string, fn: (e: unknown) => void) => {
						if (this.winHandlers.get(type) === fn) this.winHandlers.delete(type);
					},
				},
			},
		});
		Object.defineProperty(el, "scrollLeft", {
			get: () => this.sx,
			set: (v: number) => {
				this.sx = v;
				this.clampScroll();
			},
		});
		Object.defineProperty(el, "scrollTop", {
			get: () => this.sy,
			set: (v: number) => {
				this.sy = v;
				this.clampScroll();
			},
		});
		this.el = el as unknown as HTMLElement;
	}

	/** The transform on the viewer's content now ("" for none). */
	get transform(): string {
		return this.styles["transform"] ?? "";
	}

	/** A contact the window hears first, at capture: on the page, or on something outside the pane. */
	contact(type: "pointerdown" | "touchstart" | "wheel", inPane = true): void {
		this.winHandlers.get(type)?.({ type, target: inPane ? this.pageEl : {} });
	}

	fire(type: "touchstart" | "touchmove" | "touchend", pts: [number, number, number][], lifted: number[] = []): void {
		const touch = ([id, x, y]: [number, number, number]) => ({ identifier: id, clientX: x, clientY: y });
		this.handlers.get(type)?.({
			type,
			touches: pts.map(touch),
			changedTouches: lifted.map((id) => ({ identifier: id })),
			preventDefault: () => {},
			stopImmediatePropagation: () => {},
		});
	}

	/** Two fingers at spread 100 about (cx, cy). */
	fingersDown(cx = 400, cy = 300): void {
		this.fire("touchstart", [
			[1, cx - 50, cy],
			[2, cx + 50, cy],
		]);
	}

	/** Fingers to spread 100 x ratio about the same centre. */
	fingersApart(ratio: number, cx = 400, cy = 300): void {
		const half = (100 * ratio) / 2;
		this.fire("touchmove", [
			[1, cx - half, cy],
			[2, cx + half, cy],
		]);
	}

	fingersOff(): void {
		this.fire("touchend", [], [1, 2]);
	}

	/** Down, apart to ratio, off. */
	pinch(ratio: number, cx = 400, cy = 300): void {
		this.fingersDown(cx, cy);
		this.fingersApart(ratio, cx, cy);
		this.fingersOff();
	}
}
