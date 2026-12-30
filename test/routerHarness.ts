import { InlinePenCallbacks, InlinePenRouter } from "../src/inline/InlinePenRouter";
import { PenSample } from "../src/input/PointerRouter";

export type Handler = (ev: Event) => void;

export const winHandlers = new Map<string, Handler>();

export const rafCallbacks = new Map<number, FrameRequestCallback>();
export const cancelledRafIds: number[] = [];
let nextRafId = 1;

export function installFakeWindow(): () => void {
	const had = "window" in globalThis;
	const stops: Array<() => void> = [];
	if (!had) {
		(globalThis as Record<string, unknown>).window = {
			addEventListener: (type: string, h: Handler) => void winHandlers.set(type, h),
			removeEventListener: () => {},
			setTimeout: (fn: () => void, ms?: number) => {
				const id = setTimeout(fn, ms), clear = clearTimeout;
				stops.push(() => clear(id));
				return id;
			},
			clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
			requestAnimationFrame: (cb: FrameRequestCallback) => {
				const id = nextRafId++;
				rafCallbacks.set(id, cb);
				return id;
			},
			cancelAnimationFrame: (id: number) => {
				rafCallbacks.delete(id);
				cancelledRafIds.push(id);
			},
		};
	}
	return () => {
		for (const stop of stops.splice(0)) stop();
		if (!had) delete (globalThis as Record<string, unknown>).window;
	};
}

export function fakeEl() {
	const handlers = new Map<string, Handler>();
	const rawLog: Array<"add" | "remove"> = [];
	const classes = new Set<string>();
	const el = {
		handlers,
		rawLog,
		contains: (_node: unknown) => false,
		style: { touchAction: "" },
		scrollLeft: 0,
		scrollTop: 0,
		setCssStyles(styles: { touchAction?: string }) {
			if (styles.touchAction !== undefined) this.style.touchAction = styles.touchAction;
		},
		classList: {
			add: (c: string) => void classes.add(c),
			remove: (c: string) => void classes.delete(c),
			contains: (c: string) => classes.has(c),
			toggle: (c: string, on?: boolean) => {
				const want = on ?? !classes.has(c);
				if (want) classes.add(c);
				else classes.delete(c);
				return want;
			},
		},
		addEventListener(type: string, h: Handler) {
			if (type === "pointerrawupdate") rawLog.push("add");
			handlers.set(type, h);
		},
		removeEventListener(type: string, h: Handler) {
			if (type !== "pointerrawupdate") return;
			rawLog.push("remove");
			if (handlers.get(type) === h) handlers.delete(type);
		},
		getBoundingClientRect: () => ({
			left: 0,
			top: 0,
			right: 800,
			bottom: 600,
			width: 800,
			height: 600,
			x: 0,
			y: 0,
		}),
		setPointerCapture() {},
		releasePointerCapture() {},
	};
	el.contains = (node: unknown) => node === el;
	return el;
}

export interface PenOpts {
	pointerId?: number;
	isPrimary?: boolean;
	x?: number;
	y?: number;
	pressure?: number;
	buttons?: number;
	pointerType?: string;
	tiltX?: number;
	tiltY?: number;
	coalesced?: number[];
	coalescedSamples?: Array<{ t: number; x: number; y: number; pressure: number }>;
	offsetX?: number;
	offsetY?: number;
}

export function penEvent(type: string, ts: number, opts: PenOpts = {}): PointerEvent {
	const {
		x = 100,
		y = 100,
		pressure = 0.4,
		buttons = 1,
		pointerType = "pen",
		tiltX = 0,
		tiltY = 0,
		coalesced,
		coalescedSamples,
		pointerId = 7,
		isPrimary = true,
		offsetX = 0,
		offsetY = 0,
	} = opts;
	const base = {
		type,
		pointerType,
		pointerId,
		isPrimary,
		clientX: x,
		clientY: y,
		offsetX,
		offsetY,
		pressure,
		buttons,
		button: 0,
		timeStamp: ts,
		tiltX,
		tiltY,
		width: 0,
		height: 0,
		preventDefault: () => {},
		stopPropagation: () => {},
	};
	const ev = { ...base } as Record<string, unknown>;
	if (coalescedSamples) {
		ev.getCoalescedEvents = () =>
			coalescedSamples.map(
				(s) =>
					({
						...base,
						timeStamp: s.t,
						clientX: s.x,
						clientY: s.y,
						pressure: s.pressure,
					}) as unknown as PointerEvent
			);
	} else if (coalesced) {
		ev.getCoalescedEvents = () =>
			coalesced.map((cts) => ({ ...base, timeStamp: cts }) as unknown as PointerEvent);
	}
	return ev as unknown as PointerEvent;
}

export function wheelEvent(deltaX: number, deltaY: number, ts = performance.now()): WheelEvent {
	return {
		type: "wheel",
		deltaX,
		deltaY,
		timeStamp: ts,
		preventDefault: () => {},
		stopPropagation: () => {},
	} as unknown as WheelEvent;
}

export function recorder() {
	const rawCalls: PenSample[][] = [];
	const moveCounts: number[] = [];
	let downs = 0;
	let ups = 0;
	let abandons = 0;
	const cb: InlinePenCallbacks = {
		onPenDown: () => void downs++,
		onPenHover: () => {},
		onPenLeave: () => {},
		onPinch: () => {},
		onPenRaw: (samples) => void rawCalls.push(samples),
		onPenMove: (_ev, n) => void moveCounts.push(n),
		onPenUp: () => void ups++,
		onStrokeAbandoned: () => void abandons++,
	};
	return {
		cb,
		rawCalls,
		moveCounts,
		get downs() {
			return downs;
		},
		get ups() {
			return ups;
		},
		get abandons() {
			return abandons;
		},
	};
}

export function harness() {
	const el = fakeEl();
	const rec = recorder();
	const router = new InlinePenRouter(
		el as unknown as HTMLElement,
		el as unknown as HTMLElement,
		rec.cb
	);
	const fire = (ev: PointerEvent) => {
		const h = el.handlers.get(ev.type);
		if (!h && ev.type === "pointerrawupdate") return;
		if (!h) throw new Error(`router registered no handler for ${ev.type}`);
		h(ev);
	};
	const fireWin = (ev: PointerEvent) => {
		const h = winHandlers.get(ev.type);
		if (!h) throw new Error(`router registered no window handler for ${ev.type}`);
		h(ev);
	};
	const wheel = (deltaX: number, deltaY: number) => {
		const h = el.handlers.get("wheel");
		if (!h) throw new Error("router registered no handler for wheel");
		h(wheelEvent(deltaX, deltaY) as unknown as Event);
	};
	return { router, rec, fire, fireWin, wheel, el };
}

export function fedTimestamps(rawCalls: PenSample[][]): number[] {
	return rawCalls.flat().map((s) => s.timestamp);
}
