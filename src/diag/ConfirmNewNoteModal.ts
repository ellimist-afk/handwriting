import { App, Modal } from "obsidian";
import { tl } from "../i18n/tl";

/** Asks before a new note is made: the title names it, and only Create runs the write. */
export class ConfirmNewNoteModal extends Modal {
	private created = false;

	constructor(
		app: App,
		private readonly name: string,
		private readonly onCreate: () => void
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(tl("Create a new note: {name}?", { name: this.name }));
		const row = this.contentEl.createDiv({ cls: "modal-button-container" });
		const create = row.createEl("button", { text: tl("Create"), cls: "mod-cta" });
		create.addEventListener("click", () => {
			if (this.created) return;
			this.created = true;
			this.close();
			this.onCreate();
		});
		const cancel = row.createEl("button", { text: tl("Cancel") });
		cancel.addEventListener("click", () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
