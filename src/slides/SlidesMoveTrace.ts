import { diagnosticsEnabled } from "../diag/DiagSwitch";

export const SLOW_FRAME_MS = 20;

export interface MoveTraceEvent {
	ms: number;
	samples: number;
	layoutReads: number;
}

export interface MoveTraceCanvas {
	cssWidth: number;
	cssHeight: number;
	dpr: number;
}

export interface MoveTraceData {
	events: readonly MoveTraceEvent[];
	frameIntervals: readonly number[];
	canvas: MoveTraceCanvas;
}

function round2(n: number): string {
	return (Math.round(n * 100) / 100).toFixed(2);
}

export function formatMoveTrace(data: MoveTraceData): string {
	const { events, frameIntervals, canvas } = data;
	const n = events.length;
	let total = 0;
	let max = 0;
	let samples = 0;
	let layoutReads = 0;
	for (const e of events) {
		total += e.ms;
		if (e.ms > max) max = e.ms;
		samples += e.samples;
		layoutReads += e.layoutReads;
	}
	const mean = n > 0 ? total / n : 0;
	const perEvent = n > 0 ? samples / n : 0;
	let slow = 0;
	for (const ms of frameIntervals) if (ms > SLOW_FRAME_MS) slow++;
	return (
		`[slides] move trace: ${n} events, mean ${round2(mean)} ms, ` +
		`max ${round2(max)} ms, samples/event ${round2(perEvent)}, ` +
		`layout reads ${layoutReads}, frames ${frameIntervals.length}, ` +
		`slow frames ${slow} (>${SLOW_FRAME_MS} ms), ` +
		`canvas ${Math.round(canvas.cssWidth)}x${Math.round(canvas.cssHeight)}` +
		`@dpr ${round2(canvas.dpr)}`
	);
}

export interface MoveTraceHost {
	now(): number;
	requestAnimationFrame(fn: (t: number) => void): number;
	cancelAnimationFrame(handle: number): void;
}

export class SlidesMoveTrace {
	private events: MoveTraceEvent[] = [];
	private frameIntervals: number[] = [];
	private frame: number | null = null;
	private lastFrameAt = 0;
	private recording = false;
	private layoutReads = 0;
	private samples = 0;

	constructor(private readonly host: MoveTraceHost) {}

	get active(): boolean {
		return this.recording;
	}

	begin(): void {
		if (!diagnosticsEnabled()) return;
		if (this.recording) this.stopFrames();
		this.events = [];
		this.frameIntervals = [];
		this.layoutReads = 0;
		this.recording = true;
		this.lastFrameAt = this.host.now();
		this.pump();
	}

	private pump(): void {
		this.frame = this.host.requestAnimationFrame(() => {
			this.frame = null;
			if (!this.recording) return;
			const t = this.host.now();
			this.frameIntervals.push(t - this.lastFrameAt);
			this.lastFrameAt = t;
			this.pump();
		});
	}

	private stopFrames(): void {
		if (this.frame !== null) {
			this.host.cancelAnimationFrame(this.frame);
			this.frame = null;
		}
	}

	countLayoutRead(): void {
		if (this.recording) this.layoutReads++;
	}

	countSamples(n: number): void {
		if (this.recording) this.samples += n;
	}

	markHandlerStart(): number | undefined {
		if (!this.recording) return undefined;
		this.layoutReads = 0;
		this.samples = 0;
		return this.host.now();
	}

	endHandler(startedAt: number | undefined): void {
		if (startedAt === undefined || !this.recording) return;
		const ms = this.host.now() - startedAt;
		this.events.push({ ms, samples: this.samples, layoutReads: this.layoutReads });
		this.layoutReads = 0;
		this.samples = 0;
	}

	end(canvas: MoveTraceCanvas): string | null {
		if (!this.recording) return null;
		this.recording = false;
		this.stopFrames();
		return formatMoveTrace({
			events: this.events,
			frameIntervals: this.frameIntervals,
			canvas,
		});
	}

	dispose(): void {
		this.recording = false;
		this.stopFrames();
		this.events = [];
		this.frameIntervals = [];
	}
}
