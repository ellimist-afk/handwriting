import { describeEl } from "./PenHitProbe";
import { DIAG_OFF_NOTE, diagnosticsEnabled, diagnosticsEpoch } from "../diag/DiagSwitch";
import { analyzePointerDeliveryTrace, PointerDeliveryAnalysis, PointerTraceMeta, PointerTraceRole } from "./PointerDeliveryTrace";
import { captureUndoTrace, clearUndoTrace } from "../diag/UndoHistoryTrace";
import { traceNoteScale } from "../diag/TraceNoteScale";
import type { InlinePenRouter } from "./InlinePenRouter";

export interface TraceSample {
	t: number;
	x: number;
	y: number;
	p: number;
}

export interface TraceEntry {
	t: number;
	type: string;
	id: number;
	ptr: string;
	buttons: number;
	button: number;
	pressure: number;
	x: number;
	y: number;
	tx: number;
	ty: number;
	note: string;
	cs?: TraceSample[];
	eventId?: string;
	epoch?: number;
	role?: PointerTraceRole;
	sourceT?: number;
	observationT?: number;
	partial?: boolean;
	termination?: "silent-lift";
	scale?: number;
	zoom?: number;
}

const TRACE_MAX = 3000;
const TRACE_STORAGE_MAX = 20000;
const trace: TraceEntry[] = [];
let traceStorageEntries = 0;
let traceEvictedRows = 0;
let traceEvictedSamples = 0;
let traceTruncated = false;
let tracePartialBatch = false;
let traceEventSeq = 0;
let traceEventIds = new WeakMap<object, string>();
let traceCopyPartial = false;
let suppressedNative = 0;

function traceRole(type: string, cs: TraceSample[] | undefined): PointerTraceRole {
	if (/^(pointerdown|pointerup|pointercancel|window-pointerdown)$/.test(type)) return "lifecycle";
	if (type === "pointermove" || type === "pointerrawupdate") return cs && cs.length > 0 ? "sample" : "sample";
	return "annotation";
}

function eventIdentity(e: PointerEvent | null): string {
	if (e && typeof e === "object") {
		const existing = traceEventIds.get(e);
		if (existing) return existing;
		const created = `${diagnosticsEpoch()}:${++traceEventSeq}`;
		traceEventIds.set(e, created);
		return created;
	}
	return `${diagnosticsEpoch()}:${++traceEventSeq}`;
}

export function traceSampleBudget(): number {
	return Math.max(0, TRACE_STORAGE_MAX - traceStorageEntries - 1);
}

export function tr(
	type: string,
	e: PointerEvent | null,
	note = "",
	cs?: TraceSample[],
	role?: PointerTraceRole,
	termination?: "silent-lift"
): void {
	if (!diagnosticsEnabled()) return;
	const observationT = performance.now();
	const budget = traceStorageEntries >= TRACE_STORAGE_MAX ? 0 : traceSampleBudget();
	let retained = cs;
	let partial = traceCopyPartial;
	if (retained && retained.length > budget) {
		retained = retained.slice(0, budget);
		partial = true;
	}
	traceCopyPartial = false;
	const cost = 1 + (retained?.length ?? 0);
	const at = e ? traceNoteScale(e.target) : null;
	while (traceStorageEntries + cost > TRACE_STORAGE_MAX && trace.length > 0) {
		const removed = trace.shift()!;
		traceStorageEntries -= 1 + (removed.cs?.length ?? 0);
		traceEvictedRows++;
		traceEvictedSamples += removed.cs?.length ?? 0;
		traceTruncated = true;
	}
	if (traceStorageEntries + cost > TRACE_STORAGE_MAX) {
		traceTruncated = true;
		return;
	}
	const entry: TraceEntry = {
		t: observationT,
		type,
		id: e?.pointerId ?? -1,
		ptr: e?.pointerType ?? "",
		buttons: e?.buttons ?? -1,
		button: e?.button ?? -1,
		pressure: e?.pressure ?? -1,
		x: e ? e.clientX : 0,
		y: e ? e.clientY : 0,
		tx: e?.tiltX ?? 0,
		ty: e?.tiltY ?? 0,
		note,
		eventId: eventIdentity(e),
		epoch: diagnosticsEpoch(),
		role: role ?? traceRole(type, retained),
		sourceT: e?.timeStamp ?? -1,
		observationT,
		...(partial ? { partial: true } : {}),
		...(termination ? { termination } : {}),
		...(retained && retained.length > 0 ? { cs: retained } : {}),
		...(at ? { scale: at.scale, zoom: at.zoom } : {}),
	};
	trace.push(entry);
	traceStorageEntries += cost;
	if (partial) tracePartialBatch = true;
	while (traceStorageEntries > TRACE_STORAGE_MAX || trace.length > TRACE_MAX) {
		const removed = trace.shift();
		if (!removed) break;
		traceStorageEntries -= 1 + (removed.cs?.length ?? 0);
		traceEvictedRows++;
		traceEvictedSamples += removed.cs?.length ?? 0;
	}
}

export function computedTouchActionNote(label: string, el: unknown): string {
	if (!diagnosticsEnabled()) return "";
	let value = "?";
	try {
		const node = el as Element;
		const view = node.ownerDocument?.defaultView;
		value = (view ? view.getComputedStyle(node) : getComputedStyle(node)).touchAction || "?";
	} catch {
		/* empty */
	}
	return `; computed touch-action, ${label}: ${value}`;
}

export function csOf(events: ReadonlyArray<PointerEvent>): TraceSample[] {
	const limit = Math.min(events.length, traceSampleBudget());
	if (limit < events.length) traceCopyPartial = true;
	return events.slice(0, limit).map((ce) => ({ t: ce.timeStamp, x: ce.clientX, y: ce.clientY, p: ce.pressure }));
}

export function summarizeAcquisitions(
	events: ReadonlyArray<{ type: string; note: string }>
): { delivered: number; claimed: number; ignored: number; cancelled: number; pressedHover: number } {
	let delivered = 0;
	let claimed = 0;
	let ignored = 0;
	let cancelled = 0;
	let pressedHover = 0;
	for (const e of events) {
		if (e.type === "window-pointerdown") delivered++;
		else if (e.type === "pointerdown" && e.note.includes("CLAIMED")) claimed++;
		else if (e.type === "pointerdown" && e.note.includes("IGNORED")) ignored++;
		else if (e.type === "pointercancel") cancelled++;
		else if (e.type === "pen-hover" && e.note.includes("PRESSED")) pressedHover++;
	}
	return { delivered, claimed, ignored, cancelled, pressedHover };
}

export function formatInlinePenTrace(): string {
	if (trace.length === 0) {
		return diagnosticsEnabled()
			? "Handwriting pen trace: empty"
			: `Handwriting pen trace: empty. ${DIAG_OFF_NOTE}`;
	}
	const t0 = trace[0]!.t;
	const lines = trace.map((e) => {
		const at = (e.t - t0).toFixed(1).padStart(8);
		return (
			`${at}ms  ${e.type.padEnd(18)} id=${e.id} ${e.ptr || "-"} ` +
			`buttons=${e.buttons} button=${e.button} p=${e.pressure.toFixed(3)} ` +
			`(${Math.round(e.x)},${Math.round(e.y)})${e.note ? "  " + e.note : ""}`
		);
	});
	const s = summarizeAcquisitions(trace);
	return [
		`Handwriting pen trace: ${trace.length} event(s)`,
		"",
		`SUMMARY: ${s.delivered} pen contact(s) delivered to the page, ${s.claimed} claimed, ${s.ignored} ignored, ${s.cancelled} cancelled, ${suppressedNative} native event(s) suppressed by the ownership guard.`,
		s.pressedHover > 0
			? `  *** ${s.pressedHover} hover sample(s) with the pen PRESSED and no pointerdown. Search "PRESSED BUT NO". ***`
			: "  No pressed-but-undelivered hover samples.",
		s.delivered === s.claimed && s.ignored === 0 && s.cancelled === 0 && s.pressedHover === 0
			? "  Every acquisition in this capture was healthy. No failure recorded."
			: "  At least one acquisition did not follow the healthy path.",
		"",
		"How to read an acquisition:",
		"  window-pointerdown  = the PAGE received the pen contact (window capture,",
		"                        before every other listener). Absent => the browser",
		"                        never delivered it.",
		"  pointerdown … CLAIMED   = the router received it and took it. guard=prearmed",
		"                        means hover had already pan-locked the scroller;",
		"                        guard=COLD means it had not.",
		"  pointerdown … IGNORED   = the router received it and dropped it (a previous",
		"                        stroke was still active).",
		"  pointercancel       = delivered, then reclassified as a gesture by the browser.",
		"  pen-hover           = pen NEAR, no contact claimed. buttons=1 here means the",
		"                        nib was pressed and the browser sent no pointerdown.",
		"",
		...lines,
	].join("\n");
}

export type TraceEnv = Record<string, unknown>;

export interface TraceCapture {
	v: 1;
	env: TraceEnv;
	events: TraceEntry[];
	traceMeta?: PointerTraceMeta;
	analysis?: PointerDeliveryAnalysis;
}

export function captureInlinePenTrace(env: TraceEnv): TraceCapture {
	const traceMeta: PointerTraceMeta = {
		evictedRows: traceEvictedRows,
		evictedSamples: traceEvictedSamples,
		retainedRows: trace.length,
		retainedSamples: trace.reduce((sum, event) => sum + (event.cs?.length ?? 0), 0),
		truncated: traceTruncated,
		partialBatch: tracePartialBatch,
	};
	const events = trace.map((r) => ({ ...r, ...(r.cs ? { cs: r.cs.map((c) => ({ ...c })) } : {}) }));
	return {
		v: 1,
		env: { ...env, undoHistory: captureUndoTrace() },
		events,
		traceMeta,
		analysis: analyzePointerDeliveryTrace(events, traceMeta),
	};
}

export function clearInlinePenTrace(): void {
	trace.length = 0;
	traceStorageEntries = 0;
	traceEvictedRows = 0;
	traceEvictedSamples = 0;
	traceTruncated = false;
	tracePartialBatch = false;
	traceEventSeq = 0;
	traceEventIds = new WeakMap<object, string>();
	traceCopyPartial = false;
	suppressedNative = 0;
	for (const seen of liveSuppressedTypes) seen.clear();
	clearUndoTrace();
}

let mirrorRefs = 0;
let mirrorFn: ((e: Event) => void) | null = null;
const MIRRORED_TYPES = ["pointerdown", "pointercancel"] as const;
export const liveScrollers = new Set<HTMLElement>();
export const liveChromeDescribers = new Set<(target: Element | null) => string>();
export const liveSuppressedTypes = new Set<Set<string>>();

export const liveRouters = new Set<InlinePenRouter>();

export function anyHandOnGlass(): boolean {
	for (const r of liveRouters) if (r.handOnGlass()) return true;
	return false;
}

export function armWindowMirror(scrollers: () => HTMLElement[]): void {
	mirrorRefs++;
	if (mirrorFn) return;
	const fn = (e: Event) => {
		if (!diagnosticsEnabled()) return;
		const pe = e as PointerEvent;
		if (pe.pointerType !== "pen") return;
		const path = typeof pe.composedPath === "function" ? pe.composedPath() : [];
		const forUs = scrollers().some((el) => path.includes(el));
		let note = `PAGE RECEIVED IT; composed path ${forUs ? "includes" : "does NOT include"} a Handwriting editor scroller`;
		if (!forUs && pe.type === "pointerdown" && liveChromeDescribers.size > 0) {
			const target = (path[0] as Element | undefined) ?? (pe.target as Element | null) ?? null;
			for (const describe of liveChromeDescribers) {
				note += `; ${describe(target)}`;
			}
		}
		tr(`window-${pe.type}`, pe, note);
	};
	mirrorFn = fn;
	for (const type of MIRRORED_TYPES) {
		window.addEventListener(type, fn, { capture: true });
	}
}

export function disarmWindowMirror(): void {
	mirrorRefs = Math.max(0, mirrorRefs - 1);
	if (mirrorRefs > 0 || !mirrorFn) return;
	for (const type of MIRRORED_TYPES) {
		window.removeEventListener(type, mirrorFn, { capture: true });
	}
	mirrorFn = null;
}

export function traceStripClick(target: Element | null): void {
	if (!diagnosticsEnabled()) return;
	tr("strip-click", null, `reached ${describeEl(target)}`);
}

export function traceSurface(type: string, e: PointerEvent | null, note: string): void {
	if (!diagnosticsEnabled()) return;
	tr(type, e, note);
}

export function noteSuppressedNative(): void {
	suppressedNative++;
}
