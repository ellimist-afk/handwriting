import { App, Modal } from "obsidian";
import { tl } from "../i18n/tl";

let asking: AutoSvgCopyAsk | null = null;

class AutoSvgCopyAsk extends Modal {
	private answered = false;
	private cancel: HTMLButtonElement | null = null;

	constructor(
		app: App,
		private readonly done: (yes: boolean) => void
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(tl("Turn on auto-save ink as SVG?"));
		this.contentEl.createEl("p", {
			text: tl("Warning: this setting creates an SVG file next to any note you write ink on. Turning this off later does not remove files already created."),
		});
		const row = this.contentEl.createDiv({ cls: "modal-button-container" });
		row.createEl("button", { text: tl("Turn on"), cls: "mod-cta" }).addEventListener("click", () => {
			this.settle(true);
			this.close();
		});
		this.cancel = row.createEl("button", { text: tl("Cancel") });
		this.cancel.addEventListener("click", () => this.close());
	}

	open(): void {
		super.open();
		this.cancel?.focus();
	}

	onClose(): void {
		this.contentEl.empty();
		this.settle(false);
	}

	private settle(yes: boolean): void {
		if (this.answered) return;
		this.answered = true;
		if (asking === this) asking = null;
		this.done(yes);
	}
}

export function askAutoSvgCopy(app: App, done: (yes: boolean) => void): void {
	if (asking !== null) return;
	asking = new AutoSvgCopyAsk(app, done);
	asking.open();
}
