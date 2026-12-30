import { App, Modal } from "obsidian";
import { tl } from "../i18n/tl";

let asking: BlockRemoveAsk | null = null;

class BlockRemoveAsk extends Modal {
	private answered = false;

	constructor(
		app: App,
		private readonly holdsInk: boolean,
		private readonly done: (yes: boolean) => void
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(tl("Remove handwriting block?"));
		if (this.holdsInk) this.contentEl.createEl("p", { text: tl("You can get its ink back in the Ink recovery window.") });
		const row = this.contentEl.createDiv({ cls: "modal-button-container" });
		const cancel = row.createEl("button", { text: tl("Cancel") });
		cancel.addEventListener("click", () => this.close());
		row.createEl("button", { text: tl("Remove"), cls: "mod-warning" }).addEventListener("click", () => {
			this.settle(true);
			this.close();
		});
		const focusCancel = (): void => cancel.focus();
		focusCancel();
		const takeBack = (): void => {
			if (cancel.isConnected) focusCancel();
		};
		queueMicrotask(takeBack);
		cancel.win.requestAnimationFrame(takeBack);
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

export function askBlockRemove(app: App, holdsInk: boolean): Promise<boolean> {
	if (asking !== null) return Promise.resolve(false);
	return new Promise((resolve) => {
		asking = new BlockRemoveAsk(app, holdsInk, resolve);
		asking.open();
	});
}
