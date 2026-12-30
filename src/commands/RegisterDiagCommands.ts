import { installMethods } from "../inline/InstallMethods";
import { Notice, Platform, requestUrl } from "obsidian";
import { formatHost } from "../diag/PlatformCapabilities";
import { copyInlineInkMetrics, copyInlineZoomReport, copyPresentationReport, copyRegionCensus, refreshAllStrips } from "../inline/InkOverlay";
import { captureInlinePenTrace, clearInlinePenTrace, formatInlinePenTrace } from "../inline/InlinePenRouter";
import { clearHitProbe, formatHitReport, isHitProbeEnabled, setHitProbeEnabled } from "../inline/PenHitProbe";
import { clearScrollProbe, formatScrollProbe } from "../inline/ScrollProbe";
import { diagnosticsEnabled, diagnosticsEpoch, endRecordingIfCurrent, setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { mouseInkEnabled } from "../inline/MouseInk";
import { DiagnosticTextModal, showDiagnosticText } from "../diag/DiagnosticTextModal";
import { pdfInkReport } from "../pdf/PdfInkReport";
import { clearPdfPanTrace, formatPdfPanTrace } from "../pdf/PdfPanTrace";
import { runDetached } from "../util/Detached";
import { pageFlushCounts } from "../persistence/PageStoreWrite";
import { noteScaleAtTarget, noteScaleZoom } from "../diag/NoteScaleReport";
import { setTraceNoteScale } from "../diag/TraceNoteScale";
import type { HandwritingPlugin } from "../main";
import { tl } from "../i18n/tl";

declare module "../main" {
	interface HandwritingPlugin {
		registerDiagCommands(deps: RegisterDiagCommandsDeps): void;
	}
}

interface RegisterDiagCommandsDeps {
	TRACE_UPLOAD_URL: string;
	loadedBuild: (version: string) => { version: string; sourceCommit: string; sourceTree: string; dirtyStatus: string; verified: boolean };
	platformOs: () => string;
}

	function registerDiagCommands(this: HandwritingPlugin, { TRACE_UPLOAD_URL, loadedBuild, platformOs }: RegisterDiagCommandsDeps): void {
		setTraceNoteScale(noteScaleAtTarget);
		this.addCommand({
			id: "copy-inline-pen-trace",
			name: tl("Bug report: show as text"),
			callback: () => {
				if (this.guardEmptyTrace()) return;
				setDiagnosticsEnabled(false);
				this.syncRecordingBadge();
				refreshAllStrips();
				const epochAtOpen = diagnosticsEpoch();
				new DiagnosticTextModal(
					this.app,
					tl("Handwriting pen trace"),
					formatInlinePenTrace(),
					undefined,
					() => {
						if (!endRecordingIfCurrent(epochAtOpen)) return;
						clearInlinePenTrace();
						this.syncRecordingBadge();
						refreshAllStrips();
					},
					true
				).open();
			},
		});
		this.addCommand({
			id: "copy-inline-pen-trace-json",
			name: tl("Bug report: send"),
			callback: () => {
				if (this.guardEmptyTrace()) return;
				setDiagnosticsEnabled(false);
				this.syncRecordingBadge();
				refreshAllStrips();
				const capture = captureInlinePenTrace({
					loadedBuild: loadedBuild(this.manifest.version),
					host: formatHost({
						isDesktopApp: Platform.isDesktopApp,
						isMobileApp: Platform.isMobileApp,
						isIosApp: Platform.isIosApp,
						isAndroidApp: Platform.isAndroidApp,
						isTablet: Platform.isTablet,
						isPhone: Platform.isPhone,
					}),
					os: platformOs(),
					dpr: window.devicePixelRatio,
					viewport: { w: window.innerWidth, h: window.innerHeight },
					screen: { w: window.screen.width, h: window.screen.height },
					notes: noteScaleZoom(),
					settings: {
						inkSmoothing: this.settings.inkSmoothing,
						strokePrediction: this.settings.strokePrediction,
						booxMode: this.settings.booxMode,
						pressureSensitivity: this.settings.pressureSensitivity,
						legacyInkPressure: this.legacyInkPressure ?? null,
						mouseInk: this.settings.mouseInk,
						mouseInkLive: mouseInkEnabled(),
						eraserMode: this.settings.eraserMode,
						eraserRadiusPx: this.settings.eraserRadiusPx,
					},
					pageFlush: pageFlushCounts(),
				});
				const epochAtOpen = diagnosticsEpoch();
				new DiagnosticTextModal(
					this.app,
					tl("Handwriting pen trace (replay JSON)"),
					JSON.stringify(capture, null, "\t"),
					TRACE_UPLOAD_URL === ""
						? undefined
						: async (text: string) => {
								const res = await requestUrl({
									url: TRACE_UPLOAD_URL + "/upload",
									method: "POST",
									contentType: "application/json",
									body: text,
									throw: false,
								});
								const id: unknown = (res.json as { id?: unknown } | null | undefined)?.id;
								const accepted = typeof id === "number" || (typeof id === "string" && id !== "");
								if (res.status !== 200 || !accepted) {
									throw new Error(`upload refused (${res.status})`);
								}
								return String(id);
							}
,
					() => {
						if (!endRecordingIfCurrent(epochAtOpen)) return;
						clearInlinePenTrace();
						this.syncRecordingBadge();
						refreshAllStrips();
					},
					true
				).open();
			},
		});
		if (this.settings.devDiagnostics)
			this.addCommand({
			id: "toggle-pdf-ink-calibration",
			name: "Diagnostics: PDF ink calibration marks",
			callback: () => {
				this.pdfCalibration = !this.pdfCalibration;
				this.syncPdfControllers();
				for (const c of this.pdfInk.values()) c.refresh();
				new Notice(
					this.pdfCalibration
						? "Handwriting: PDF calibration marks on (page 1 and every 10th)"
						: "Handwriting: PDF calibration marks off"
				);
			},
		});
		if (this.settings.devDiagnostics)
			this.addCommand({
			id: "show-pdf-view-report",
			name: "Diagnostics: show PDF view report",
			callback: () => {
				const controllers = [...this.pdfInk.values()]
					.map((c, i) => `--- ink controller ${i + 1} ---\n${c.describe()}`)
					.join("\n");
				const body =
					`${pdfInkReport(this.app)}\n\n` +
					`reload poll: ${this.pollStats.ticks} ticks, ${this.pollStats.checks} checks ` +
					`(${this.pollStats.hidden} skipped hidden, ${this.pollStats.spaced} spaced ` +
					`out; every tick was a check before today)\n` +
					`calibration marks: ${this.pdfCalibration ? "ON" : "off"}\n` +
					`${controllers || "(no ink controller attached)"}`;
				showDiagnosticText(this.app, "Handwriting PDF view report", body);
			},
		});
		if (this.settings.devDiagnostics)
			this.addCommand({
			id: "show-ink-metrics",
			name: "Diagnostics: show ink metrics",
			callback: () => {
				showDiagnosticText(this.app, "Handwriting ink metrics", copyInlineInkMetrics());
			},
		});
		if (this.settings.devDiagnostics) {
			this.addCommand({
				id: "start-ink-trace",
				name: "Diagnostics: start ink trace",
				callback: async () => {
					new Notice(await this.inkTrace.start());
				},
			});
			this.addCommand({
				id: "stop-ink-trace",
				name: "Diagnostics: stop ink trace",
				callback: async () => {
					new Notice(await this.inkTrace.stop((text) => new Notice(text)));
				},
			});
		}
		if (this.settings.devDiagnostics)
			this.addCommand({
			id: "clear-inline-pen-trace",
			name: "Diagnostics: clear pen trace",
			callback: () => {
				clearInlinePenTrace();
				new Notice("Handwriting: pen trace cleared");
			},
		});
		if (this.settings.devDiagnostics)
			this.addCommand({
			id: "copy-inline-zoom-report",
			name: "Diagnostics: show zoom report",
			callback: () => {
				showDiagnosticText(this.app, "Handwriting zoom report", copyInlineZoomReport());
			},
		});

		if (this.settings.devDiagnostics) {
			this.addCommand({
				id: "toggle-inline-hit-probe",
				name: "Diagnostics: toggle pointer hit probe",
				callback: () => {
					const on = !isHitProbeEnabled();
					setHitProbeEnabled(on);
					if (on) clearHitProbe();
					new Notice(`Handwriting: pointer hit probe ${on ? "on. Hover, then touch down." : "off"}`);
				},
			});
		}
		if (this.settings.devDiagnostics) {
			this.addCommand({
				id: "copy-inline-hit-report",
				name: "Diagnostics: show pointer hit report",
				callback: () => {
					showDiagnosticText(this.app, "Handwriting pointer hit report", formatHitReport());
				},
			});
		}
		if (this.settings.devDiagnostics) {
			this.addCommand({
				id: "clear-inline-hit-probe",
				name: "Diagnostics: clear pointer hit probe",
				callback: () => {
					clearHitProbe();
					new Notice("Handwriting: pointer hit probe cleared");
				},
			});
		}
		if (this.settings.devDiagnostics) {
			this.addCommand({
				id: "copy-region-census",
				name: "Diagnostics: show region census",
				callback: () => {
					showDiagnosticText(this.app, "Handwriting region census", copyRegionCensus());
				},
			});
		}
		if (this.settings.devDiagnostics) {
			this.addCommand({
				id: "copy-presentation-capture",
				name: "Diagnostics: show presentation capture",
				callback: () => {
					runDetached(
						copyPresentationReport().then((report) =>
							showDiagnosticText(this.app, "Handwriting presentation capture", report)
						),
						"prepare a presentation capture",
						() =>
							new Notice(
								"Handwriting: could not prepare the presentation capture. See the developer console."
							)
					);
				},
			});
		}
		this.addCommand({
			id: "toggle-diagnostics",
			name: tl("Bug report: record"),
			callback: () => {
				const on = !diagnosticsEnabled();
				setDiagnosticsEnabled(on);
				this.syncRecordingBadge();
				refreshAllStrips();
				new Notice(tl("Handwriting: recording {value}", { value: on ? tl("on") : tl("off") }));
			},
		});
		if (this.settings.devDiagnostics) {
			this.addCommand({
				id: "copy-inline-scroll-trace",
				name: "Diagnostics: show scroll trace",
				callback: () => {
					showDiagnosticText(this.app, "Handwriting scroll trace", formatScrollProbe(loadedBuild(this.manifest.version)));
				},
			});
		}
		if (this.settings.devDiagnostics) {
			this.addCommand({
				id: "clear-inline-scroll-trace",
				name: "Diagnostics: clear scroll trace",
				callback: () => {
					clearScrollProbe();
					new Notice("Handwriting: scroll trace cleared");
				},
			});
		}
		if (this.settings.devDiagnostics) {
			this.addCommand({
				id: "copy-pdf-pan-trace",
				name: "Diagnostics: show PDF pan trace",
				callback: () => {
					showDiagnosticText(this.app, "Handwriting PDF pan trace", formatPdfPanTrace());
				},
			});
		}
		if (this.settings.devDiagnostics) {
			this.addCommand({
				id: "clear-pdf-pan-trace",
				name: "Diagnostics: clear PDF pan trace",
				callback: () => {
					clearPdfPanTrace();
					new Notice("Handwriting: PDF pan trace cleared");
				},
			});
		}

		if (this.settings.devDiagnostics) {
			this.addCommand({
				id: "open-pen-diagnostics",
				name: "Diagnostics: open pen probe",
				callback: () => {
					runDetached(this.openPenDiagnostics(), "open the pen probe");
				},
			});
		}
	}

export function installRegisterDiagCommands(proto: HandwritingPlugin): void {
	installMethods(proto, {
		registerDiagCommands,
	});
}
