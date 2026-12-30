export interface ContentTracingLike {
	startRecording(options: { included_categories: string[]; recording_mode?: string }): Promise<void>;
	stopRecording(resultFilePath?: string): Promise<string>;
}

export const INK_TRACE_CATEGORIES = [
	"devtools.timeline",
	"disabled-by-default-devtools.timeline",
	"disabled-by-default-devtools.timeline.frame",
	"toplevel",
	"blink.user_timing",
	"v8.execute",
	"input",
	"latencyInfo",
	"benchmark",
	"cc",
	"gpu",
	"viz",
	"toplevel.flow",
	"blink",
	"disabled-by-default-devtools.timeline.stack",
	"disabled-by-default-gpu.service",
	"disabled-by-default-cc.debug",
];

export function resolveContentTracing(
	req: ((m: string) => unknown) | undefined = (typeof window === "undefined" ? undefined : (window as { require?: (m: string) => unknown }).require)
): ContentTracingLike | null {
	if (typeof req !== "function") return null;
	const pick = (m: string): ContentTracingLike | null => {
		try {
			const mod = req(m) as { contentTracing?: ContentTracingLike; remote?: { contentTracing?: ContentTracingLike } } | undefined;
			const ct = m === "electron" ? mod?.remote?.contentTracing : mod?.contentTracing;
			return typeof ct?.startRecording === "function" && typeof ct.stopRecording === "function" ? ct : null;
		} catch {
			return null;
		}
	};
	return pick("@electron/remote") ?? pick("electron");
}

export function inkTraceFileName(now: Date): string {
	return `ink-trace-${now.toISOString().replace(/[:.]/g, "-")}.json`;
}

export class InkTraceRecorder {
	private recording = false;

	constructor(
		private readonly tracing: () => ContentTracingLike | null,
		private readonly outDir: () => string | null,
		private readonly now: () => Date = () => new Date()
	) {}

	get isRecording(): boolean {
		return this.recording;
	}

	async start(): Promise<string> {
		if (this.recording) return "Handwriting: ink trace already recording";
		const ct = this.tracing();
		if (!ct) return "Handwriting: ink trace not available here (no Electron content tracing)";
		try {
			await ct.startRecording({ included_categories: INK_TRACE_CATEGORIES, recording_mode: "record-until-full" });
		} catch (e) {
			return `Handwriting: ink trace did not start (${String(e)})`;
		}
		this.recording = true;
		return "Handwriting: ink trace recording - draw, then stop ink trace";
	}

	async stop(notify?: (text: string) => void): Promise<string> {
		if (!this.recording) {
			const ct = this.tracing();
			if (!ct) return "Handwriting: no ink trace recording";
			try {
				await ct.stopRecording();
				return "Handwriting: stopped an ink trace left running from before; not saved";
			} catch {
				return "Handwriting: no ink trace recording";
			}
		}
		const ct = this.tracing();
		const dir = this.outDir();
		if (!ct) return "Handwriting: ink trace not available here (no Electron content tracing)";
		if (!dir) return "Handwriting: ink trace has nowhere to save (no plugin folder on disk)";
		notify?.("Handwriting: stopping ink trace, saving the file...");
		try {
			const saved = await ct.stopRecording(`${dir}/${inkTraceFileName(this.now())}`);
			this.recording = false;
			return `Handwriting: ink trace saved to ${saved}`;
		} catch (e) {
			return `Handwriting: ink trace did not stop (${String(e)})`;
		}
	}

	async stopLeftover(): Promise<void> {
		this.recording = false;
		try {
			await this.tracing()?.stopRecording();
		} catch {
			/* empty */
		}
	}
}

export async function stopTraceAtUnload(recorder: InkTraceRecorder | undefined, devDiagnostics: boolean): Promise<void> {
	if (!recorder || !(recorder.isRecording || devDiagnostics)) return;
	await recorder.stopLeftover();
}
