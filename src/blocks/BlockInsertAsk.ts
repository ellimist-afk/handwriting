import { App, Modal } from "obsidian";
import { tl } from "../i18n/tl";

export const BLOCK_INSERT_SEEN_KEY = "handwriting-block-insert-seen";

export type VaultLocalStorage = Pick<App, "loadLocalStorage" | "saveLocalStorage">;

let asking: BlockInsertAsk | null = null;

class BlockInsertAsk extends Modal {
	private answered = false;

	constructor(
		app: App,
		private readonly done: (yes: boolean) => void
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(tl("Insert handwriting block?"));
		this.contentEl.createEl("p", {
			text: tl("Warning: inserting a handwriting block creates an SVG file in your vault for each block you insert."),
		});
		const row = this.contentEl.createDiv({ cls: "modal-button-container" });
		row.createEl("button", { text: tl("Insert"), cls: "mod-cta" }).addEventListener("click", () => {
			this.settle(true);
			this.close();
		});
		const cancel = row.createEl("button", { text: tl("Cancel") });
		cancel.addEventListener("click", () => this.close());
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

export function blockInsertSeen(storage: VaultLocalStorage): boolean {
	return storage.loadLocalStorage(BLOCK_INSERT_SEEN_KEY) === true;
}

export function askBlockInsert(app: App): Promise<boolean> {
	if (blockInsertSeen(app)) return Promise.resolve(true);
	if (asking !== null) return Promise.resolve(false);
	return new Promise((resolve) => {
		asking = new BlockInsertAsk(app, (yes) => {
			if (yes) app.saveLocalStorage(BLOCK_INSERT_SEEN_KEY, true);
			resolve(yes);
		});
		asking.open();
	});
}
