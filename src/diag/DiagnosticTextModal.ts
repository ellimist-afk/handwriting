import { App, Modal, Notice, Platform } from "obsidian";
import { endRecordingForReport } from "./DiagSwitch";
import { createFreshFile } from "../export/CreateFreshFile";
import { tl } from "../i18n/tl";
import { ConfirmNewNoteModal } from "./ConfirmNewNoteModal";

const UPLOAD_TIMEOUT_MS = 30_000;

export class DiagnosticTextModal extends Modal {
	constructor(
		app: App,
		private readonly heading: string,
		private readonly text: string,
		private readonly upload?: (text: string) => Promise<string>,
		private readonly onDelivered?: () => void,
		private readonly warnClose = false
	) {
		super(app);
	}

	private deliveredOnce = false;

	private delivered(): void {
		if (this.deliveredOnce) return;
		this.deliveredOnce = true;
		this.onDelivered?.();
	}

	private uploadedId: string | null = null;

	onOpen(): void {
		this.contentEl.empty();
		this.contentEl.addClass("handwriting-diagnostic-text-modal");
		this.contentEl.createEl("h2", { text: this.heading });
		this.contentEl.createEl("p", {
			text: Platform.isMobileApp
				? this.upload
					? tl("Tap Copy to paste it into a message, Upload to send it straight to the developer, or Save to vault for a note instead.")
					: tl("Tap Copy, then paste it into a message. Save to vault writes it to a note instead.")
				: this.upload
					? tl("Press Copy, or select the text and Ctrl+C. Upload sends it straight to the developer.")
					: tl("Press Copy, or select the text and press Ctrl+C."),
		});
		let summary: HTMLElement | null = null;
		if (this.upload) {
			summary = this.contentEl.createEl("p", { cls: "handwriting-diagnostic-summary" });
			try {
				const parsed = JSON.parse(this.text) as {
					events?: Array<{ cs?: unknown[] }>;
				};
				const events = parsed.events?.length ?? 0;
				const samples =
					parsed.events?.reduce((n, e) => n + (Array.isArray(e.cs) ? e.cs.length : 0), 0) ?? 0;
				summary.setText(tl("{events} events captured, {samples} pen samples", { events, samples }));
			} catch {
				summary.setText(tl("Recording ready"));
			}
		}
		const field = this.contentEl.createEl("textarea", {
			cls: "handwriting-diagnostic-text",
			attr: { "aria-label": this.heading },
		});
		field.readOnly = true;
		field.value = this.text;
		if (this.upload) field.addClass("handwriting-diagnostic-collapsed");

		const controls = this.contentEl.createDiv({ cls: "handwriting-diagnostic-text-controls" });
		controls.addEventListener("click", (ev) => {
			(ev.target as HTMLElement | null)?.blur?.();
		});

		if (this.upload) {
			const up = controls.createEl("button", { text: tl("Upload to developer"), cls: "mod-cta" });
			up.addEventListener("click", () => {
				if (this.uploadedId) return;
				up.disabled = true;
				up.setText(tl("Uploading…"));
				let settled = false;
				const first = (run: () => void): void => {
					if (settled) return;
					settled = true;
					window.clearTimeout(timer);
					run();
				};
				const failed = (): void => {
					up.disabled = false;
					up.setText(tl("Upload to developer"));
					new Notice(tl("Handwriting: upload failed - copy or save to vault instead"));
				};
				const timer = window.setTimeout(() => first(failed), UPLOAD_TIMEOUT_MS);
				this.upload!(this.text)
					.then((id) => first(() => {
						this.uploadedId = id;
						this.delivered();
						up.setText(tl("Uploaded"));
						const done = this.contentEl.createDiv({ cls: "handwriting-upload-done" });
						done.createSpan({ text: tl("id ") });
						done.createSpan({ cls: "handwriting-upload-id", text: id });
						const copyId = done.createEl("button", { text: tl("Copy ID") });
						copyId.addEventListener("click", () => {
							void this.copyToClipboard(id, copyId, tl("Copy ID"), false);
						});
						summary?.setText(tl("Uploaded"));
						new Notice(tl("Handwriting: uploaded - id {id}", { id }), 10000);
					}))
					.catch(() => first(failed));
			});
		}

		const copy = controls.createEl("button", { text: tl("Copy"), cls: this.upload ? "" : "mod-cta" });
		copy.addEventListener("click", () => {
			void this.copyToClipboard(this.text, copy, tl("Copy"), true);
		});

		const save = controls.createEl("button", { text: tl("Save to vault") });
		save.addEventListener("click", () => {
			this.confirmSaveToVault();
		});

		if (this.upload) {
			const details = controls.createEl("button", { text: tl("Show data") });
			details.addEventListener("click", () => {
				const hidden = field.classList.toggle("handwriting-diagnostic-collapsed");
				details.setText(hidden ? tl("Show data") : tl("Hide data"));
			});
		}

		const close = controls.createEl("button", { text: tl("Close") });
		if (this.warnClose) close.addClass("mod-warning");
		close.addEventListener("click", () => this.close());

		if (!Platform.isMobileApp && !this.upload) {
			window.setTimeout(() => {
				field.focus();
				field.select();
			}, 0);
		}
	}

	private async copyToClipboard(
		text: string,
		button: HTMLButtonElement,
		label: string,
		markDelivered: boolean
	): Promise<void> {
		const done = () => {
			button.setText(tl("Copied"));
			window.setTimeout(() => button.setText(label), 1500);
		};
		try {
			const clipboard = (button.ownerDocument?.defaultView?.navigator ?? navigator).clipboard;
			if (clipboard?.writeText) {
				await clipboard.writeText(text);
				done();
				if (markDelivered) this.delivered();
				return;
			}
		} catch {
			/* empty */
		}
		new Notice(tl("Handwriting: could not copy. Use save to vault instead."), 8000);
	}

	private confirmSaveToVault(): void {
		const base = reportBase();
		const text = this.text;
		new ConfirmNewNoteModal(this.app, freeReportPath(this.app, base), () => void this.saveToVault(base, text)).open();
	}

	private async saveToVault(base: string, text: string): Promise<void> {
		try {
			const { path: saved } = await createFreshFile(
				async () => freeReportPath(this.app, base),
				(path) => this.app.vault.create(path, text),
				1
			);
			new Notice(tl("Handwriting: saved to {saved}", { saved }), 8000);
			this.delivered();
		} catch (err) {
			new Notice(tl("Handwriting: could not save the report: {err}", { err: String(err) }), 10000);
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

function stamp(): string {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, "0");
	return (
		`${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
		`-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
	);
}

export function reportBase(): string {
	return `handwriting-diagnostics-${stamp()}`;
}

function freeReportPath(app: App, base: string): string {
	let path = `${base}.md`;
	let n = 2;
	while (app.vault.getAbstractFileByPath(path)) {
		path = `${base}-${n++}.md`;
	}
	return path;
}

export function showDiagnosticText(app: App, heading: string, text: string): void {
	const stopped = endRecordingForReport();
	new DiagnosticTextModal(app, heading, text).open();
	if (stopped) new Notice(tl("Handwriting: recording stopped"));
}
