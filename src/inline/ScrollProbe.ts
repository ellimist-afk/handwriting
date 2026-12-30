import { DIAG_OFF_NOTE, diagnosticsEnabled, setDiagnosticsRecordingHook } from "../diag/DiagSwitch";
import { scrollWriterTrace } from "../diag/ScrollWriterTrace";
import { handInputTrace } from "../diag/ScrollJumpTrace";
import { timerHost } from "../util/RuntimeScheduler";

interface WheelEntry {
	kind: "wheel";
	t: number;
	deltaX: number;
	deltaY: number;
	deltaMode: number;
	ctrlKey: boolean;
	scrollLeft: number;
	scrollTop: number;
	duringStroke: boolean;
}

interface ScrollEntry {
	kind: "scroll";
	t: number;
	scrollLeft: number;
	scrollTop: number;
	dLeft: number;
	dTop: number;
	sinceWheelMs: number;
	sinceTouchMs: number;
	duringStroke: boolean;
}

interface SchedEntry {
	kind: "sched";
	t: number;
	via: string;
}

interface RepaintEntry {
	kind: "repaint";
	t: number;
	waitedMs: number;
	camX: number;
	camY: number;
	documentTop: number;
	contentLeft: number;
	rectLeft: number;
	rectTop: number;
	scale: number;
	scrollLeft: number;
	scrollTop: number;
	strokesDrawn: number;
	locked: boolean;
	driftX: number;
	driftY: number;
	work?: string;
	bandMoved?: boolean;
	carried?: boolean;
	syncCameraMs?: number;
	paintMs?: number;
	allFrom?: string;
	camDeltaX?: number;
	camDeltaY?: number;
	panBaked?: boolean;
	damageIn?: string;
}

interface ExtentEntry {
	kind: "extent";
	t: number;
	what: string;
}

interface PenDownEntry {
	kind: "pendown";
	t: number;
	sinceWheelMs: number;
	sinceScrollMs: number;
	clientX: number;
	clientY: number;
	noteX: number;
	noteY: number;
	scrollLeft: number;
	scrollTop: number;
	rectLeft: number;
	rectTop: number;
	cssW: number;
	cssH: number;
	camX: number;
	camY: number;
	scale: number;
	spacerLeft: number;
	spacerTop: number;
	axisPatched: boolean;
	scrollWidth: number;
	scrollHeight: number;
	clientWidth: number;
	clientHeight: number;
}

interface CommitEntry {
	kind: "commit";
	t: number;
	strokeId: string;
	points: number;
	bboxX: number;
	bboxY: number;
	bboxW: number;
	bboxH: number;
	visible: boolean;
	storeCount: number;
	camX: number;
	camY: number;
	scrollLeft: number;
	scrollTop: number;
	driftX: number;
	driftY: number;
	scrollsDuring: number;
	wetPx: number;
	committedPx: number;
	sampleW: number;
	sampleH: number;
	clippedPct: number;
	topEl: string;
}

interface LayersEntry {
	kind: "layers";
	t: number;
	cssScale: number;
	rasterScale: number;
	backing: number;
	tileW: number;
	tileH: number;
	tileGrid: number | null;
	tailW: number;
	tailH: number;
	tailGrid: number | null;
	tailMode: string;
	bandW: number;
	bandH: number;
	dpr?: number;
}

interface SaveEntry {
	kind: "save";
	t: number;
	writeSyncMs: number;
	readSyncMs: number | null;
	len: number;
}

interface GapEntry {
	kind: "gap";
	t: number;
	start: number;
	lenMs: number;
	hidden: boolean;
}

interface LongTaskEntry {
	kind: "longtask";
	t: number;
	start: number;
	lenMs: number;
	name: string;
}

type ProbeEntry =
	| GapEntry
	| LongTaskEntry
	| SaveEntry
	| LayersEntry
	| WheelEntry
	| ScrollEntry
	| SchedEntry
	| RepaintEntry
	| ExtentEntry
	| PenDownEntry
	| CommitEntry;

const MAX_ENTRIES = 6000;
const entries: ProbeEntry[] = [];

let lastWheelAt = Number.NEGATIVE_INFINITY;
let lastTouchAt = Number.NEGATIVE_INFINITY;
let lastScrollLeft = 0;
let lastScrollTop = 0;
let pendingSchedAt: number | null = null;

function traceMark(name: string): void {
	try {
		performance.mark(name);
	} catch {
		/* empty */
	}
}

function push(e: ProbeEntry): void {
	entries.push(e);
	if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
}

export function clearScrollProbe(): void {
	entries.length = 0;
	pendingSchedAt = null;
}

export function scrollProbeTouch(): void {
	if (!diagnosticsEnabled()) return;
	lastTouchAt = performance.now();
}

export function scrollProbeWheel(
	e: WheelEvent,
	scrollLeft: number,
	scrollTop: number,
	duringStroke = false
): void {
	if (!diagnosticsEnabled()) return;
	lastWheelAt = performance.now();
	push({
		kind: "wheel",
		t: lastWheelAt,
		deltaX: e.deltaX,
		deltaY: e.deltaY,
		deltaMode: e.deltaMode,
		ctrlKey: e.ctrlKey,
		scrollLeft,
		scrollTop,
		duringStroke,
	});
}

let lastScrollAt = Number.NEGATIVE_INFINITY;

export function scrollProbeScroll(
	scrollLeft: number,
	scrollTop: number,
	duringStroke = false
): void {
	if (!diagnosticsEnabled()) return;
	traceMark(`hw:scroll x=${scrollLeft} y=${scrollTop}`);
	const t = performance.now();
	push({
		kind: "scroll",
		t,
		scrollLeft,
		scrollTop,
		dLeft: scrollLeft - lastScrollLeft,
		dTop: scrollTop - lastScrollTop,
		sinceWheelMs: t - lastWheelAt,
		sinceTouchMs: t - lastTouchAt,
		duringStroke,
	});
	lastScrollLeft = scrollLeft;
	lastScrollTop = scrollTop;
	lastScrollAt = t;
}

export function scrollProbeSchedule(via: string): void {
	if (!diagnosticsEnabled()) return;
	const t = performance.now();
	if (pendingSchedAt === null) pendingSchedAt = t;
	push({ kind: "sched", t, via });
}

export function scrollProbeRepaint(g: {
	camX: number;
	camY: number;
	documentTop: number;
	contentLeft: number;
	rectLeft: number;
	rectTop: number;
	scale: number;
	scrollLeft: number;
	scrollTop: number;
	strokesDrawn: number;
	locked: boolean;
	driftX: number;
	driftY: number;
	work?: string;
	bandMoved?: boolean;
	carried?: boolean;
	syncCameraMs?: number;
	paintMs?: number;
	allFrom?: string;
	camDeltaX?: number;
	camDeltaY?: number;
	panBaked?: boolean;
	damageIn?: string;
}): void {
	if (!diagnosticsEnabled()) return;
	traceMark(`hw:repaint work=${g.work ?? "?"} band=${g.bandMoved ? "moved" : "still"} x=${g.scrollLeft} y=${g.scrollTop}`);
	const t = performance.now();
	push({
		kind: "repaint",
		t,
		waitedMs: pendingSchedAt === null ? 0 : t - pendingSchedAt,
		...g,
	});
	pendingSchedAt = null;
}

export function scrollProbeExtent(what: string): void {
	if (!diagnosticsEnabled()) return;
	push({ kind: "extent", t: performance.now(), what });
}

export function scrollProbePenDown(
	g: Omit<PenDownEntry, "kind" | "t" | "sinceWheelMs" | "sinceScrollMs">
): void {
	if (!diagnosticsEnabled()) return;
	const t = performance.now();
	push({
		kind: "pendown",
		t,
		sinceWheelMs: t - lastWheelAt,
		sinceScrollMs: t - lastScrollAt,
		...g,
	});
}

export function scrollProbeCommit(g: Omit<CommitEntry, "kind" | "t">): void {
	if (!diagnosticsEnabled()) return;
	push({ kind: "commit", t: performance.now(), ...g });
}

export function scrollProbeLayers(g: Omit<LayersEntry, "kind" | "t">): void {
	if (!diagnosticsEnabled()) return;
	push({ kind: "layers", t: performance.now(), ...g });
}

export function scrollProbeSave(g: Omit<SaveEntry, "kind" | "t">): void {
	if (!diagnosticsEnabled()) return;
	push({ kind: "save", t: performance.now(), ...g });
	traceMark(`hw:save write-sync=${g.writeSyncMs.toFixed(2)} read-sync=${g.readSyncMs === null ? "none" : g.readSyncMs.toFixed(2)} len=${g.len}`);
}

const GAP_TICK_MS = 10;
const GAP_MS = 20;
let gapTimer: number | null = null;
let gapDue = 0;
let longTasks: PerformanceObserver | null = null;

function gapTick(): void {
	gapTimer = null;
	if (!diagnosticsEnabled()) return;
	const now = performance.now();
	const late = now - gapDue;
	if (late > GAP_MS) {
		const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
		push({ kind: "gap", t: now, start: gapDue, lenMs: late, hidden });
	}
	gapDue = now + GAP_TICK_MS;
	gapTimer = timerHost().setTimeout(gapTick, GAP_TICK_MS);
}

function mainThreadProbe(on: boolean): void {
	scrollWriterTrace(on);
	handInputTrace(on);
	if (!on) {
		if (gapTimer !== null) timerHost().clearTimeout(gapTimer);
		gapTimer = null;
		longTasks?.disconnect();
		longTasks = null;
		return;
	}
	if (gapTimer === null) {
		gapDue = performance.now() + GAP_TICK_MS;
		gapTimer = timerHost().setTimeout(gapTick, GAP_TICK_MS);
	}
	if (
		longTasks === null &&
		typeof PerformanceObserver !== "undefined" &&
		(PerformanceObserver.supportedEntryTypes ?? []).includes("longtask")
	) {
		longTasks = new PerformanceObserver((list) => {
			if (!diagnosticsEnabled()) return;
			const t = performance.now();
			for (const e of list.getEntries()) {
				push({ kind: "longtask", t, start: e.startTime, lenMs: e.duration, name: e.name });
			}
		});
		longTasks.observe({ type: "longtask" });
	}
}

setDiagnosticsRecordingHook(mainThreadProbe);

export function stopMainThreadProbe(): void {
	mainThreadProbe(false);
}


export function bboxVisibleInViewport(
	bbox: { x: number; y: number; width: number; height: number },
	cam: { x: number; y: number },
	cssW: number,
	cssH: number
): boolean {
	return !(
		bbox.x > cam.x + cssW ||
		bbox.y > cam.y + cssH ||
		bbox.x + bbox.width < cam.x ||
		bbox.y + bbox.height < cam.y
	);
}

export function classifyScroll(sinceWheelMs: number, sinceTouchMs: number): string {
	const wheelFresh = sinceWheelMs < 200;
	const touchFresh = sinceTouchMs < 200;
	if (wheelFresh && (!touchFresh || sinceWheelMs <= sinceTouchMs)) return "wheel";
	if (touchFresh) return "touch";
	if (sinceWheelMs === Number.POSITIVE_INFINITY && sinceTouchMs === Number.POSITIVE_INFINITY) {
		return "program";
	}
	return sinceWheelMs <= sinceTouchMs ? "wheel-tail" : "touch-tail";
}

function fmtAge(ms: number): string {
	return Number.isFinite(ms) ? `${ms.toFixed(0)}ms` : "never";
}

function fmtCamDelta(dx: number | undefined, dy: number | undefined): string {
	return dx === undefined || dy === undefined ? "-" : `(${dx.toExponential(2)},${dy.toExponential(2)})`;
}

export function formatScrollProbe(build?: { version: string; sourceTree: string }): string {
	const header = `Handwriting scroll probe: version=${build?.version ?? "unknown"} build=${build?.sourceTree ?? "unverified"}`;
	if (entries.length === 0) {
		return `${header}\n${diagnosticsEnabled()
			? "no samples. Scroll (touchpad and touchscreen), draw, then copy again."
			: `no samples. ${DIAG_OFF_NOTE}`}`;
	}

	let wheels = 0;
	let wheelDx = 0;
	let wheelDxMax = 0;
	let wheelCtrl = 0;
	let scrolls = 0;
	let scrollsWheel = 0;
	let scrollsTouch = 0;
	let scrollLeftNonZero = 0;
	let maxAbsScrollLeft = 0;
	let repaints = 0;
	let repaintWaitMax = 0;
	let lockedRepaints = 0;
	let maxLockedDrift = 0;
	let scrollsDuringStroke = 0;
	let wheelsDuringStroke = 0;
	let extents = 0;
	let commits = 0;
	let commitsInvisible = 0;
	let commitsDrifted = 0;
	let commitsUnpainted = 0;
	let maxCommitDrift = 0;
	let downs = 0;
	let layerStrokes = 0;
	let tileOff = 0;
	let tailFull = 0;
	for (const e of entries) {
		switch (e.kind) {
			case "wheel":
				wheels++;
				wheelDx += Math.abs(e.deltaX);
				if (Math.abs(e.deltaX) > wheelDxMax) wheelDxMax = Math.abs(e.deltaX);
				if (e.ctrlKey) wheelCtrl++;
				if (e.duringStroke) wheelsDuringStroke++;
				break;
			case "scroll": {
				scrolls++;
				const cls = classifyScroll(e.sinceWheelMs, e.sinceTouchMs);
				if (cls.startsWith("wheel")) scrollsWheel++;
				else if (cls.startsWith("touch")) scrollsTouch++;
				if (e.scrollLeft !== 0) scrollLeftNonZero++;
				if (Math.abs(e.scrollLeft) > maxAbsScrollLeft) {
					maxAbsScrollLeft = Math.abs(e.scrollLeft);
				}
				if (e.duringStroke) scrollsDuringStroke++;
				break;
			}
			case "repaint": {
				repaints++;
				if (e.waitedMs > repaintWaitMax) repaintWaitMax = e.waitedMs;
				if (e.locked) {
					lockedRepaints++;
					const d = Math.hypot(e.driftX, e.driftY);
					if (d > maxLockedDrift) maxLockedDrift = d;
				}
				break;
			}
			case "extent":
				extents++;
				break;
			case "pendown":
				downs++;
				break;
			case "layers":
				layerStrokes++;
				if (e.tileW <= 1 && e.tileH <= 1) tileOff++;
				if (e.tailW >= e.bandW && e.tailH >= e.bandH) tailFull++;
				break;
			case "commit": {
				commits++;
				if (!e.visible) commitsInvisible++;
				const d = Math.hypot(e.driftX, e.driftY);
				if (d > 0.5) commitsDrifted++;
				if (d > maxCommitDrift) maxCommitDrift = d;
				if (e.committedPx === 0 || e.wetPx === 0) commitsUnpainted++;
				break;
			}
		}
	}
	const lines: string[] = [
		header,
		`${entries.length} event(s)`,
		"",
		"SUMMARY",
		`  wheel events            : ${wheels}  (|deltaX| total ${wheelDx.toFixed(1)}, max ${wheelDxMax.toFixed(1)}, ctrl held on ${wheelCtrl})`,
		`  scroll events           : ${scrolls}  (wheel-driven ${scrollsWheel}, touch-driven ${scrollsTouch})`,
		`  scrollLeft ≠ 0          : ${scrollLeftNonZero} scroll event(s), max |scrollLeft| ${maxAbsScrollLeft}`,
		`     (the extent spacer makes the scroller horizontally scrollable;`,
		`      wheel input can pan that axis, an axis-locked finger cannot;`,
		`      nonzero here after touchpad-only scrolling is the divergence)`,
		`  repaints                : ${repaints}  (max request→run wait ${repaintWaitMax.toFixed(1)}ms)`,
		`  spacer/axis mutations   : ${extents}`,
		`  pen-downs / commits     : ${downs} / ${commits}`,
		`  live layers per stroke  : ${layerStrokes} stroke(s), wet tile off in ${tileOff}, tail full size in ${tailFull}`,
		`  commits NOT intersecting the viewport at commit time: ${commitsInvisible}` +
			(commitsInvisible > 0 ? "   *** accepted-but-invisible: render path ***" : ""),
		"",
		"STROKE-FRAME DESYNC (scroll while a pen stroke is active)",
		`  wheel / scroll events DURING an active stroke : ${wheelsDuringStroke} / ${scrollsDuringStroke}`,
		`  locked repaints (stroke frame frozen)         : ${lockedRepaints}, max ink-layer drift ${maxLockedDrift.toFixed(1)}px`,
		`  commits with frame drift > 0.5px              : ${commitsDrifted}, max ${maxCommitDrift.toFixed(1)}px` +
			(commitsDrifted > 0
				? "   *** stroke committed in a frame the scroller had left: visible snap-back ***"
				: ""),
		"",
		"PAINT GROUND TRUTH (pixel readback over each stroke's screen bbox)",
		`  commits with ZERO painted pixels (wet or committed): ${commitsUnpainted}` +
			(commitsUnpainted > 0
				? "   *** accepted-but-unpainted: the dead zone is at the canvas ***"
				: ""),
		"",
		"TIMELINE (newest last; wheel/scroll collapsed to every entry, ages vs last wheel/touch)",
	];

	const t0 = entries[0]!.t;
	for (const e of entries) {
		const at = (e.t - t0).toFixed(1).padStart(9);
		switch (e.kind) {
			case "wheel":
				lines.push(
					`${at}  wheel    dX=${e.deltaX.toFixed(2)} dY=${e.deltaY.toFixed(2)} mode=${e.deltaMode} ctrl=${e.ctrlKey ? 1 : 0}  scroll=(${e.scrollLeft},${e.scrollTop})` +
						(e.duringStroke ? "  *** DURING STROKE ***" : "")
				);
				break;
			case "scroll":
				lines.push(
					`${at}  scroll   (${e.scrollLeft},${e.scrollTop}) d=(${e.dLeft},${e.dTop})  src=${classifyScroll(e.sinceWheelMs, e.sinceTouchMs)} wheel ${fmtAge(e.sinceWheelMs)} touch ${fmtAge(e.sinceTouchMs)}` +
						(e.duringStroke ? "  *** DURING STROKE ***" : "")
				);
				break;
			case "sched":
				lines.push(`${at}  sched    repaint requested via ${e.via}`);
				break;
			case "repaint":
				lines.push(
					`${at}  repaint  +${e.waitedMs.toFixed(1)}ms  cam=(${e.camX.toFixed(2)},${e.camY.toFixed(2)}) docTop=${e.documentTop.toFixed(2)} contentLeft=${e.contentLeft.toFixed(2)} rect=(${e.rectLeft.toFixed(2)},${e.rectTop.toFixed(2)}) scale=${e.scale} scroll=(${e.scrollLeft},${e.scrollTop}) strokes=${e.strokesDrawn}` +
						(e.work !== undefined
							? ` work=${e.work} band=${e.bandMoved ? "moved" : "still"} carry=${e.carried ? "yes" : "no"} sync=${(e.syncCameraMs ?? 0).toFixed(2)}ms paint=${(e.paintMs ?? 0).toFixed(2)}ms` +
								(e.allFrom !== undefined ? ` from=${e.allFrom || "-"} dcam=${fmtCamDelta(e.camDeltaX, e.camDeltaY)}` : "") +
								(e.damageIn !== undefined ? ` bake=${e.panBaked ? "yes" : "no"} in=${e.damageIn}` : "")
							: "") +
						(e.locked
							? `  LOCKED drift=(${e.driftX.toFixed(1)},${e.driftY.toFixed(1)})`
							: "")
				);
				break;
			case "extent":
				lines.push(`${at}  extent   ${e.what}`);
				break;
			case "pendown":
				lines.push(
					`${at}  PENDOWN  client(${e.clientX.toFixed(1)},${e.clientY.toFixed(1)}) note(${e.noteX.toFixed(1)},${e.noteY.toFixed(1)}) cam=(${e.camX.toFixed(2)},${e.camY.toFixed(2)}) scroll=(${e.scrollLeft},${e.scrollTop}) rect=(${e.rectLeft.toFixed(2)},${e.rectTop.toFixed(2)}) canvas=${e.cssW.toFixed(0)}x${e.cssH.toFixed(0)} scale=${e.scale} spacer=(${e.spacerLeft},${e.spacerTop}) axisPatched=${e.axisPatched} scrollWH=${e.scrollWidth}x${e.scrollHeight} clientWH=${e.clientWidth}x${e.clientHeight} lastWheel=${fmtAge(e.sinceWheelMs)} lastScroll=${fmtAge(e.sinceScrollMs)}`
				);
				break;
			case "layers":
				lines.push(
					`${at}  LAYERS   cssScale=${e.cssScale} raster=${e.rasterScale} backing=${e.backing} tile=${e.tileW}x${e.tileH} tileGrid=${e.tileGrid ?? "none"} tail=${e.tailW}x${e.tailH} tailGrid=${e.tailGrid ?? "none"} tailMode=${e.tailMode} band=${e.bandW}x${e.bandH}` +
						(e.dpr !== undefined ? ` dpr=${e.dpr}` : "") +
						(e.tileW <= 1 && e.tileH <= 1 ? "  tile OFF" : "") +
						(e.tailW >= e.bandW && e.tailH >= e.bandH ? "  tail FULL" : "")
				);
				break;
			case "commit":
				lines.push(
					`${at}  COMMIT   ${e.strokeId.slice(0, 8)} pts=${e.points} bbox=(${e.bboxX.toFixed(1)},${e.bboxY.toFixed(1)} ${e.bboxW.toFixed(1)}x${e.bboxH.toFixed(1)}) cam=(${e.camX.toFixed(2)},${e.camY.toFixed(2)}) scroll=(${e.scrollLeft},${e.scrollTop}) store=${e.storeCount}  visible=${e.visible ? "yes" : "NO ***"}` +
						`  drift=(${e.driftX.toFixed(1)},${e.driftY.toFixed(1)}) scrollsDuring=${e.scrollsDuring}` +
						(Math.hypot(e.driftX, e.driftY) > 0.5 ? "  *** FRAME DESYNC: ink will snap by this much ***" : "") +
						`  wetPx=${e.wetPx} commitPx=${e.committedPx} sample=${e.sampleW.toFixed(0)}x${e.sampleH.toFixed(0)} clipped=${(e.clippedPct * 100).toFixed(0)}% top=${e.topEl}` +
						(e.wetPx === 0 || e.committedPx === 0 ? "  *** UNPAINTED ***" : "")
				);
				break;
			case "save":
				lines.push(
					`${at}  SAVE     write-sync=${e.writeSyncMs.toFixed(2)}ms read-sync=${e.readSyncMs === null ? "none" : `${e.readSyncMs.toFixed(2)}ms`} len=${e.len}`
				);
				break;
			case "gap":
				lines.push(`${at}  GAP      start=${(e.start - t0).toFixed(1)} len=${e.lenMs.toFixed(1)}ms` + (e.hidden ? " hidden" : ""));
				break;
			case "longtask":
				lines.push(`${at}  LONGTASK start=${(e.start - t0).toFixed(1)} len=${e.lenMs.toFixed(1)}ms name=${e.name}`);
				break;
		}
	}
	return lines.join("\n");
}
