import { DIAG_OFF_NOTE, diagnosticsEnabled } from "../diag/DiagSwitch";

export type PdfPanKind = "pan" | "scroll";

export interface PdfPanEntry {
	kind: PdfPanKind;
	t: number;
	sincePrevMs: number;
	handlerMs: number;
	dx: number;
	dy: number;
	samples: number;
	coalesced: number;
	ptr: string;
	repaint: boolean;
	frameMs: number;
}

const PAN_TRACE_MAX = 600;

const moves: PdfPanEntry[] = [];
const lastAt: Record<PdfPanKind, number> = {
	pan: Number.NEGATIVE_INFINITY,
	scroll: Number.NEGATIVE_INFINITY,
};

export interface PanFrameSource {
	requestAnimationFrame(cb: (t: number) => void): number;
}

export function coalescedCount(ev: PointerEvent | undefined): number {
	if (!ev || typeof ev.getCoalescedEvents !== "function") return 0;
	return ev.getCoalescedEvents().length;
}

function push(entry: PdfPanEntry, win: PanFrameSource | null): void {
	lastAt[entry.kind] = entry.t;
	moves.push(entry);
	if (moves.length > PAN_TRACE_MAX) moves.splice(0, moves.length - PAN_TRACE_MAX);
	win?.requestAnimationFrame((frameT) => {
		entry.frameMs = (Number.isFinite(frameT) ? frameT : performance.now()) - entry.t;
	});
}

export function recordPdfPanMove(
	m: Omit<PdfPanEntry, "kind" | "repaint" | "sincePrevMs" | "frameMs">,
	win: PanFrameSource | null
): void {
	if (!diagnosticsEnabled()) return;
	push(
		{ ...m, kind: "pan", repaint: false, sincePrevMs: m.t - lastAt.pan, frameMs: -1 },
		win
	);
}

export function recordPdfScrollEvent(
	s: { t: number; handlerMs: number; repaint: boolean },
	win: PanFrameSource | null
): void {
	if (!diagnosticsEnabled()) return;
	push(
		{
			kind: "scroll",
			t: s.t,
			handlerMs: s.handlerMs,
			repaint: s.repaint,
			dx: 0,
			dy: 0,
			samples: 0,
			coalesced: 0,
			ptr: "",
			sincePrevMs: s.t - lastAt.scroll,
			frameMs: -1,
		},
		win
	);
}

export function clearPdfPanTrace(): void {
	moves.length = 0;
	lastAt.pan = Number.NEGATIVE_INFINITY;
	lastAt.scroll = Number.NEGATIVE_INFINITY;
}

export function pdfPanMoves(): ReadonlyArray<PdfPanEntry> {
	return moves;
}

function p95(values: number[]): number {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const rank = Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1);
	return sorted[Math.max(0, rank)] ?? 0;
}

function mean(values: number[]): number {
	if (values.length === 0) return 0;
	let sum = 0;
	for (const v of values) sum += v;
	return sum / values.length;
}

function pointerLabel(entries: ReadonlyArray<PdfPanEntry>): string {
	const counts = new Map<string, number>();
	for (const e of entries) {
		const key = e.ptr === "" ? "?" : e.ptr;
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
	if (ordered.length === 1) return ordered[0]![0];
	return ordered.map(([k, n]) => `${k}(${n})`).join("+");
}

const SLOW_FRAME_MS = 20;

function commonStats(entries: ReadonlyArray<PdfPanEntry>): string {
	const handler: number[] = [];
	const gaps: number[] = [];
	let slow = 0;
	for (const e of entries) {
		handler.push(e.handlerMs);
		if (e.frameMs >= 0) {
			gaps.push(e.frameMs);
			if (e.frameMs > SLOW_FRAME_MS) slow++;
		}
	}
	const gapPart =
		gaps.length === 0
			? "gap not measured (0 framed)"
			: `gap mean ${mean(gaps).toFixed(1)}ms p95 ${p95(gaps).toFixed(1)}ms over ${gaps.length} framed`;
	return (
		`handler mean ${mean(handler).toFixed(3)}ms p95 ${p95(handler).toFixed(3)}ms | ` +
		`${gapPart} | frames over ${SLOW_FRAME_MS}ms: ${slow}`
	);
}

function panSummary(entries: ReadonlyArray<PdfPanEntry>): string {
	let coalesced = 0;
	for (const e of entries) if (e.coalesced > 0) coalesced++;
	return (
		`pdf pan: ${entries.length} move(s) ptr=${pointerLabel(entries)} ` +
		`coalesced ${coalesced}/${entries.length} | ${commonStats(entries)}`
	);
}

function scrollSummary(entries: ReadonlyArray<PdfPanEntry>): string {
	let repainted = 0;
	for (const e of entries) if (e.repaint) repainted++;
	return (
		`pdf scroll: ${entries.length} event(s) repaint ${repainted}/${entries.length} | ` +
		`${commonStats(entries)}`
	);
}

export function summarizePdfPanMoves(entries: ReadonlyArray<PdfPanEntry>): string {
	if (entries.length === 0) return "pdf pan: no moves recorded";
	const pans = entries.filter((e) => e.kind !== "scroll");
	const scrolls = entries.filter((e) => e.kind === "scroll");
	const lines = [pans.length === 0 ? "pdf pan: no moves recorded" : panSummary(pans)];
	if (scrolls.length > 0) lines.push(scrollSummary(scrolls));
	return lines.join("\n");
}

function fmtSince(ms: number): string {
	return Number.isFinite(ms) ? `+${ms.toFixed(1)}ms` : "+--";
}

function fmtFrame(ms: number): string {
	return ms < 0 ? "frame --" : `frame ${ms.toFixed(1)}ms`;
}

export function formatPdfPanTrace(): string {
	if (moves.length === 0) {
		return diagnosticsEnabled()
			? "Handwriting PDF pan trace: no moves. Pan a PDF with the Pan tool, then show this again."
			: `Handwriting PDF pan trace: no moves. ${DIAG_OFF_NOTE}`;
	}
	const t0 = moves[0]!.t;
	const rows = moves.map((m) => {
		const head =
			`${(m.t - t0).toFixed(1).padStart(9)}ms  ${m.kind.padEnd(6)} ` +
			`${fmtSince(m.sincePrevMs).padStart(9)}  handler ${m.handlerMs.toFixed(3)}ms  `;
		const body =
			m.kind === "scroll"
				? `repaint=${m.repaint ? "yes" : "no "}`
				: `ptr=${(m.ptr || "-").padEnd(6)} d=(${m.dx.toFixed(1)},${m.dy.toFixed(1)}) ` +
					`n=${m.samples} coalesced=${m.coalesced}`;
		return `${head}${body}  ${fmtFrame(m.frameMs)}`;
	});
	return [
		`Handwriting PDF pan trace: ${moves.length} entr(ies)`,
		"",
		summarizePdfPanMoves(moves),
		"",
		"How to read a row:",
		"  pan        a move of the Pan tool: what the tip cost while it held the page.",
		"  scroll     a native scroll of the viewer - finger, wheel, scrollbar, or the",
		"             pan's own write coming back round: what OUR handler cost on it.",
		"  +N         since the previous row OF THE SAME KIND.",
		"  handler    time inside that handler, and nothing the browser did around it.",
		"  ptr        (pan) the pointerType holding the page: pen, touch or mouse.",
		"  d          (pan) the scroll delta this batch applied, CSS px.",
		"  n          (pan) samples in the batch.",
		"  coalesced  (pan) the batch size the browser delivered. 0 = not coalesced, one",
		"             event per sample - four times the work at a pen's 240 Hz.",
		"  repaint    (scroll) the band moved, so a repaint was scheduled. This is where",
		"             an expensive scroll event differs from a cheap one.",
		`  frame      row -> the next animation frame. Over ${SLOW_FRAME_MS}ms is a frame the`,
		"             hand can see missing, whatever the handler column says.",
		"",
		...rows,
	].join("\n");
}
