import { StrokeMetrics } from "../ink/StrokeMetrics";
import { ribbonCacheStats } from "../ink/StrokeRenderer";
import { getInlineTool, penReticleEnabled } from "../inline/InkOverlay";
import { traceSurface } from "../inline/InlinePenRouter";
import { describeEl } from "../inline/PenHitProbe";
import { PenSample } from "../input/PointerRouter";
import { PenContactIntent, tipMode } from "../inline/TipMode";
import { PageBox, toPagePoint } from "./PageMap";
import { ProbedViewer, probeViewer } from "./PdfViewerProbe";
import { installMethods } from "../inline/InstallMethods";
import type { ReticleOutcome, PdfInkController } from "./PdfInkController";

declare module "./PdfInkController" {
	interface PdfInkController {
		recordDown(ev: PointerEvent | undefined, sample: PenSample, box: PageBox, scale: number, scroller: HTMLElement, content: { x: number; y: number }): void;
		recordDownUnsafe(ev: PointerEvent | undefined, sample: PenSample, box: PageBox, scale: number, scroller: HTMLElement, content: { x: number; y: number }): void;
		describe(): string;
		tracePenDown(ev: PointerEvent | undefined, box: PageBox, scale: number, intent: PenContactIntent, probed: ProbedViewer): void;
		traceRawBatch(branch: string, sampleCount: number, ev: PointerEvent | undefined, reticleNote: string): void;
		describeReticleOutcome(outcome: ReticleOutcome | null): string;
		recordReticleOutcome(outcome: ReticleOutcome | null): void;
		startFrameTicker(): void;
		stopFrameTicker(): void;
		endMetrics(): void;
		tracePenUp(ev: PointerEvent | undefined): void;
	}
}

function pdfRawShouldEmitBatch(index: number): boolean {
	return index <= 5 || index % 25 === 0;
}


	function recordDown(this: PdfInkController,
		ev: PointerEvent | undefined,
		sample: PenSample,
		box: PageBox,
		scale: number,
		scroller: HTMLElement,
		content: { x: number; y: number }
	): void {
		try {
			this.recordDownUnsafe(ev, sample, box, scale, scroller, content);
		} catch {
			this.lastDownDebug = "  (unreadable this time)";
		}
	}

	function recordDownUnsafe(this: PdfInkController,
		ev: PointerEvent | undefined,
		sample: PenSample,
		box: PageBox,
		scale: number,
		scroller: HTMLElement,
		content: { x: number; y: number }
	): void {
		const r = (v: number): string => v.toFixed(2);
		const p = toPagePoint(box, scale, content.x, content.y);
		const rect = scroller.getBoundingClientRect();
		const attached = this.overlays.get(box.pageNumber);
		const overlay = attached?.canvas.getBoundingClientRect() ?? null;
		const lines = [
			`  client (${ev ? r(ev.clientX) : "?"}, ${ev ? r(ev.clientY) : "?"})  type ${ev?.pointerType ?? "?"}`,
			`  sample (${r(sample.x)}, ${r(sample.y)})  scroller rect (${r(rect.left)}, ${r(rect.top)})` +
				`  scroll (${r(scroller.scrollLeft)}, ${r(scroller.scrollTop)})`,
			`  content (${r(content.x)}, ${r(content.y)})  box page ${box.pageNumber}` +
				` at (${r(box.leftPx)}, ${r(box.topPx)}) size ${r(box.widthPx)}x${r(box.heightPx)}`,
			`  scale ${scale.toFixed(6)} (viewer says ${this.probe()?.scaleFactor?.toFixed(6) ?? "?"})` +
				`  page point (${p ? r(p.x) : "?"}, ${p ? r(p.y) : "?"})`,
		];
		if (overlay && p) {
			let sx = overlay.left + p.x * (overlay.width / box.widthPx) * scale;
			let sy = overlay.top + p.y * (overlay.height / box.heightPx) * scale;
			const band = attached?.paintedBand ?? null;
			const pageW = attached?.canvas.parentElement?.clientWidth ?? 0;
			const pageH = attached?.canvas.parentElement?.clientHeight ?? 0;
			if (
				band &&
				band.width > 0 &&
				band.height > 0 &&
				pageW > 0 &&
				pageH > 0 &&
				(band.left !== 0 || band.top !== 0 || band.width !== pageW || band.height !== pageH)
			) {
				sx = overlay.left + ((p.x * scale * pageW) / box.widthPx - band.left) * (overlay.width / band.width);
				sy = overlay.top + ((p.y * scale * pageH) / box.heightPx - band.top) * (overlay.height / band.height);
			}
			lines.push(
				`  overlay rect (${r(overlay.left)}, ${r(overlay.top)}) size ${r(overlay.width)}x${r(overlay.height)}`,
				`  ink lands at client (${r(sx)}, ${r(sy)})` +
					(ev ? `  DELTA (${r(sx - ev.clientX)}, ${r(sy - ev.clientY)})` : "")
			);
		} else {
			lines.push(`  overlay: ${overlay ? "present" : "NOT ATTACHED YET"}  page point: ${p ? "ok" : "null"}`);
		}
		this.lastDownDebug = lines.join("\n");
	}

	function describe(this: PdfInkController): string {
		const probed = probeViewer(this.root, this.win);
		if (!probed) return "  controller: viewer not recognized";
		const live = probed.pages.filter((p) => p.hasCanvas).map((p) => p.pageNumber);
		const attached = [...this.overlays.keys()].sort((a, b) => a - b);
		const asked = probed.pages
			.filter((p) => this.strokes(p.pageNumber).length > 0)
			.map((p) => p.pageNumber);
		return [
			`  document id: ${this.documentId() ?? "(not identified yet - strokes are refused)"}`,
			`  viewer probes: ${this.probeReads} read, ${
				this.probeServed + this.probeInStroke
			} avoided (${this.probeInStroke} inside a stroke, ${this.probeServed} from cache)`,
			`  bound element: ${
				this.boundScroller === probed.scroller
					? "current"
					: "STALE - the viewer was replaced, rebinding"
			}`,
			`  live pages (viewer): ${live.join(", ") || "(none)"}`,
			`  pages with strokes to draw: ${asked.join(", ") || "(none)"}`,
			`  overlays attached: ${attached.join(", ") || "(none)"}`,
			`  overlays detached by the viewer: ${this.orphanCount}`,
			`  pages refused as rotated: ${[...this.rotated].join(", ") || "(none)"}`,
			`  palm touches shielded: ${this.palmShield.rejected}`,
			`  palm line: ${this.palmShield.describeLine()}`,
			`  recent touch contacts (radius px, shield verdict):` +
				(this.palmShield.recent.length > 0
					? "\n" +
						this.palmShield.recent
							.map(
								(c, i) =>
									`    ${i + 1}. rX=${c.radiusX.toFixed(1)} rY=${c.radiusY.toFixed(1)} -> ${
										c.swallowed ? "swallowed (palm)" : "let through"
									}`
							)
							.join("\n")
					: " (none this session)"),
			`  pinches bridged: ${this.pinchBridge.bridged}`,
			`  pinch ends by cause: ${this.pinchBridge.describeEnds()}`,
			`  last pinch end that was not a lift: ${this.pinchBridge.lastEndNotLift ?? "(none this session)"}`,
			`  ribbon cache (all surfaces): ${ribbonCacheStats().hits} hit / ${ribbonCacheStats().misses} miss`,
			`  ink metrics (${this.metrics.summaries.length} stroke(s) this session):` +
				(this.metrics.summaries.length > 0
					? "\n" +
						StrokeMetrics.summaryText(this.metrics.summaries[this.metrics.summaries.length - 1]!)
							.split("\n")
							.map((line) => `    ${line}`)
							.join("\n")
					: " (none yet - draw a stroke first)"),
			`  last pen-down:${this.lastDownDebug ? "\n" + this.lastDownDebug : " (none this session)"}`,
			`  pen trace: this surface writes pdf-pendown / pdf-raw / pdf-penup / pdf-hover lines into the shared handwriting pen trace above (Diagnostics: begin recording, then Bug report: show as text) - search for "pdf-" there, not here.`,
		].join("\n");
	}

	function tracePenDown(this: PdfInkController,
		ev: PointerEvent | undefined,
		box: PageBox,
		scale: number,
		intent: PenContactIntent,
		probed: ProbedViewer
	): void {
		const tool = getInlineTool();
		const cursorParentIsScroller = this.cursorEl?.parentElement === probed.scroller;
		const note =
			`ptr=${ev?.pointerType ?? "?"} intent=${intent} mouseStroke=${this.mouseStroke} ` +
			`erasing=${this.erasing} tip=${tipMode()} tool=${tool} page=${box.pageNumber} ` +
			`scale=${scale.toFixed(6)} probe=ok scaleFactor=${probed.scaleFactor?.toFixed(6) ?? "null"} ` +
			`scroller=${describeEl(probed.scroller)} cursorEl=${this.cursorEl ? "present" : "none"} ` +
			`cursorParentIsScroller=${cursorParentIsScroller} reticleEnabled=${penReticleEnabled()}`;
		traceSurface("pdf-pendown", ev ?? null, note);
	}

	function traceRawBatch(this: PdfInkController, branch: string, sampleCount: number, ev: PointerEvent | undefined, reticleNote: string): void {
		const index = this.pdfTrace.batchIndex;
		const note = `batch=${index} n=${sampleCount} branch=${branch} ${reticleNote}`;
		this.pdfTrace.lastNote = note;
		this.pdfTrace.lastEv = ev ?? null;
		if (pdfRawShouldEmitBatch(index)) {
			this.pdfTrace.lastEmittedIndex = index;
			traceSurface("pdf-raw", ev ?? null, note);
		}
	}

	function describeReticleOutcome(this: PdfInkController, outcome: ReticleOutcome | null): string {
		if (outcome === null) return "reticle=not-attempted";
		if (outcome === "wrote") return `reticle=wrote transform=${this.lastCursorTransform ?? "?"}`;
		return `reticle=skipped reason=${outcome}`;
	}

	function recordReticleOutcome(this: PdfInkController, outcome: ReticleOutcome | null): void {
		this.pdfTrace.reticleAttempts++;
		const key = outcome ?? "not-attempted";
		this.pdfTrace.reticleOutcomeCounts[key] = (this.pdfTrace.reticleOutcomeCounts[key] ?? 0) + 1;
	}

	function startFrameTicker(this: PdfInkController): void {
		if (this.frameTicking) return;
		this.frameTicking = true;
		const tick = (ts: number): void => {
			if (!this.frameTicking) return;
			this.snapPreview?.check();
			this.metrics.recordFrame(ts);
			this.win.requestAnimationFrame(tick);
		};
		this.win.requestAnimationFrame(tick);
	}

	function stopFrameTicker(this: PdfInkController): void {
		this.frameTicking = false;
	}

	function endMetrics(this: PdfInkController): void {
		this.stopFrameTicker();
		if (!this.metricsLive) return;
		this.metricsLive = false;
		this.metrics.end(performance.now());
	}

	function tracePenUp(this: PdfInkController, ev: PointerEvent | undefined): void {
		if (this.pdfTrace.batchIndex > 0 && this.pdfTrace.lastEmittedIndex !== this.pdfTrace.batchIndex) {
			traceSurface(
				"pdf-raw",
				this.pdfTrace.lastEv,
				`${this.pdfTrace.lastNote} (forced at pen-up, rate limit had skipped it)`
			);
		}
		const wasErasing = this.erasing;
		const cursorHidden =
			wasErasing ||
			this.panLast !== null ||
			this.spaceLineY !== null ||
			this.dragFrom !== null ||
			this.lassoPts.length > 0;
		const counts = this.pdfTrace.reticleOutcomeCounts;
		const wrote = counts["wrote"] ?? 0;
		const skipped = this.pdfTrace.reticleAttempts - wrote;
		let dominant = "n/a";
		let dominantCount = 0;
		for (const key of Object.keys(counts)) {
			if (key === "wrote") continue;
			const n = counts[key] ?? 0;
			if (n > dominantCount) {
				dominant = key;
				dominantCount = n;
			}
		}
		traceSurface(
			"pdf-penup",
			ev ?? null,
			`wasErasing=${wasErasing} cursorHidden=${cursorHidden} batches=${this.pdfTrace.batchIndex} ` +
				`reticleSkipped=${skipped}/${this.pdfTrace.reticleAttempts} dominantSkipReason=${dominant}`
		);
	}

export function installPdfTrace(proto: PdfInkController): void {
	installMethods(proto, {
		recordDown,
		recordDownUnsafe,
		describe,
		tracePenDown,
		traceRawBatch,
		describeReticleOutcome,
		recordReticleOutcome,
		startFrameTicker,
		stopFrameTicker,
		endMetrics,
		tracePenUp,
	});
}
