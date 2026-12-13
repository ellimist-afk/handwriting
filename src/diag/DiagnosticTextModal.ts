import { App, Modal, Notice, Platform } from "obsidian";
import { endRecordingForReport } from "./DiagSwitch";
import { createFreshFile } from "../export/CreateFreshFile";
import { tl } from "../i18n/tl";
import { ConfirmNewNoteModal } from "./ConfirmNewNoteModal";

/**
 * How long an upload may hang before the button is handed back.
 *
 * The payload is a text blob and the endpoint is a small worker, so anything
 * past this is a request that is not coming back - a captive portal, a dead
 * tunnel, a device that went offline mid-tap. Generous enough not to cut off
 * a slow mobile connection that is genuinely working.
 */
const UPLOAD_TIMEOUT_MS = 30_000;

/**
 * A selectable diagnostics report, with two ways off the device.
 *
 * v0.13.12 and earlier said "the report is selected, press Ctrl+C" and relied
 * on a programmatic `select()` over a read-only textarea. Both halves of that
 * assume a desktop: an iPad has no Ctrl key unless a keyboard case is
 * attached, and iOS doesn't reliably raise its Copy affordance for a selection
 * the page made instead of one the user made. If a remote tester runs every
 * gesture and then can't get the report off the device, the whole session was
 * wasted, so the report leaves by an explicit button now, and by a file in the
 * vault when the clipboard won't play.
 */
export class DiagnosticTextModal extends Modal {
	constructor(
		app: App,
		private readonly heading: string,
		private readonly text: string,
		/**
		 * When present, the modal offers an Upload button that sends the
		 * text to the developer and resolves to a short receipt id. Only
		 * the replay-JSON command passes this: a report a stranger on an
		 * e-ink tablet can send with ONE tap, because copy-pasting a
		 * megabyte of JSON through a Boox on-screen keyboard is where bug
		 * reports go to die.
		 */
		private readonly upload?: (text: string) => Promise<string>,
		/**
		 * Fired once, on the FIRST successful delivery - copy, save to
		 * vault, or upload. "Delivering the report ends the recording" is
		 * the rule; which door it left through is irrelevant. Failed
		 * attempts never fire it.
		 */
		private readonly onDelivered?: () => void,
		/** Bug report windows only: Close takes Obsidian's warning look. */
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

	/** Set once an upload succeeds; blocks accidental duplicates. */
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
		// With an Upload button present the reporter's job is one tap; the
		// raw data is a wall of JSON that buries the tap. It collapses behind
		// a toggle - still there for Copy and for anyone who wants to look,
		// no longer the first thing on screen.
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
		// A clicked button held keyboard focus, and themes animate the
		// focus ring - the upload button sat there sparkling in a square
		// after every press. Click means done; the ring is for keyboards.
		controls.addEventListener("click", (ev) => {
			(ev.target as HTMLElement | null)?.blur?.();
		});

		if (this.upload) {
			// Primary and FIRST: the whole flow exists for this tap. Copy was
			// wearing the accent while Upload sat third and plain.
			const up = controls.createEl("button", { text: tl("Upload to developer"), cls: "mod-cta" });
			up.addEventListener("click", () => {
				if (this.uploadedId) return; // one recording, one upload
				up.disabled = true;
				up.setText(tl("Uploading…"));
				// A hung request never settles, and this promise was the only
				// thing that could re-enable the button - so an upload with no
				// network on the other end left it disabled at "Uploading…"
				// for the life of the modal, with the other two ways of
				// getting the text out still sitting right there unusable in
				// the user's mind. First outcome wins; a success arriving
				// after the deadline is dropped, because the UI has already
				// offered a retry and a second upload of a diagnostic blob
				// costs nothing.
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
						// The id used to live ONLY in a ten-second toast: look
						// away to start writing the report and it was gone,
						// unrecoverable. It lands in the modal now and stays.
						const done = this.contentEl.createDiv({ cls: "handwriting-upload-done" });
						done.createSpan({ text: tl("id ") });
						done.createSpan({ cls: "handwriting-upload-id", text: id });
						// A BUTTON, not a clickable span: the id is eight
						// characters a tester has to get into a message from a
						// tablet, where selecting it by hand is the worst text
						// gesture there is - and an id that copied on click
						// without saying so would be a secret nobody finds.
						const copyId = done.createEl("button", { text: tl("Copy ID") });
						copyId.addEventListener("click", () => {
							// NOT `delivered()`: the upload above already
							// delivered this report and called it. Copying the
							// id is the tester getting a reference back out,
							// which delivers nothing.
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
			// Copying the REPORT is delivery - that is the whole point of the
			// button when there is no upload - so this one marks it.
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
			this.contentEl.createEl("p", {
				cls: "handwriting-diagnostic-upload-note",
				text:
					tl("Upload sends this recording - pen coordinates, timing and device info, never your note text - to the developer. Copy and Save to vault never touch the network."),
			});
		}

		const close = controls.createEl("button", { text: tl("Close") });
		if (this.warnClose) close.addClass("mod-warning");
		close.addEventListener("click", () => this.close());

		// Selecting on open is a desktop convenience; on iOS it summons the
		// selection UI (and sometimes the keyboard) over the buttons the
		// tester is being told to press.
		if (!Platform.isMobileApp && !this.upload) {
			window.setTimeout(() => {
				field.focus();
				field.select();
			}, 0);
		}
	}

	/**
	 * The clipboard write has to happen inside the click handler to count as a
	 * user gesture in WKWebView. When the async API is missing or blocked the
	 * Save to vault button is the fallback; the old execCommand path retired
	 * with the directory review (both real platforms take the API path).
	 *
	 * ONE clipboard path for the whole modal, which is why this takes what to
	 * copy rather than reading `this.text`: the report and the upload id are
	 * both copied from here, so the gesture rule, the missing-API fallback and
	 * the failure Notice are stated once. A second spelling of "how this app
	 * copies" is what goes stale when a platform changes.
	 *
	 * `markDelivered` is the one thing the two callers genuinely differ on.
	 * Copying the REPORT hands the diagnostics to a human and is the delivery;
	 * copying the ID after an upload delivers nothing - the upload already
	 * did, and already called `delivered()`.
	 */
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
			// The button's own window: in a popout the main window's clipboard
			// refuses the write (audit 60).
			const clipboard = (button.ownerDocument?.defaultView?.navigator ?? navigator).clipboard;
			if (clipboard?.writeText) {
				await clipboard.writeText(text);
				done();
				if (markDelivered) this.delivered();
				return;
			}
		} catch {
			/* fall through to the selection path */
		}
		// No execCommand fallback: it is deprecated, the directory flags
		// it, and both real platforms take the clipboard API path (verified
		// on the ipads 2026-08-26). Anything left over has Save to vault.
		new Notice(tl("Handwriting: could not copy. Use save to vault instead."), 8000);
	}

	/** Save to vault: a box names the new note first, and only its Create writes it. */
	private confirmSaveToVault(): void {
		const base = reportBase();
		const text = this.text;
		new ConfirmNewNoteModal(this.app, freeReportPath(this.app, base), () => void this.saveToVault(base, text)).open();
	}

	/**
	 * The fallback that cannot fail silently: the report becomes a note. A
	 * tester who can reach their vault can always get the file out, and it
	 * survives the modal being closed by accident.
	 */
	private async saveToVault(base: string, text: string): Promise<void> {
		// Both taken at the press of Save to vault: two reports saved inside one
		// second share a base name, so the scan has to run inside the turn - but
		// the second it stamps, and the text it saves, are that press's own.
		try {
			const { path: saved } = await createFreshFile(
				// The whole scan, inside the turn. Choosing outside it is what
				// let two saves in one second pick the same name and the second
				// replace the first, both of them reporting delivery.
				async () => freeReportPath(this.app, base),
				(path) => this.app.vault.create(path, text),
				// One attempt, as this caller always made: a save that fails still
				// fails once and says so, rather than quietly trying eight names.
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

/** Filename-safe local timestamp. No colons: they are illegal on Windows. */
function stamp(): string {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, "0");
	return (
		`${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
		`-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
	);
}

/** A report's note name before any -2, stamped now. */
export function reportBase(): string {
	return `handwriting-diagnostics-${stamp()}`;
}

/** The first free note path for a report: the name the box shows and the write takes. */
function freeReportPath(app: App, base: string): string {
	let path = `${base}.md`;
	let n = 2;
	// getFileByPath answers null for a FOLDER at this path, not just a
	// free one - commit 56e981b's swap made this loop call a folder
	// free and hand it to vault.create, which then throws (1.4.6-
	// design.md 5m/AF3). This is a plain existence test, not "is
	// there a file to read", so it needs the abstract getter, which
	// answers non-null for either kind.
	while (app.vault.getAbstractFileByPath(path)) {
		path = `${base}-${n++}.md`;
	}
	return path;
}

export function showDiagnosticText(app: App, heading: string, text: string): void {
	// Every diagnostics report comes through here, so this is the one place
	// that has to end the capture. The text was already gathered above, so
	// what the reader sees is unaffected.
	const stopped = endRecordingForReport();
	new DiagnosticTextModal(app, heading, text).open();
	if (stopped) new Notice(tl("Handwriting: recording stopped"));
}
