export * from "../../test/render/blockColumnWidthObsidian";

export class Modal {
	static open: Modal | null = null;
	readonly titleEl = document.createElement("div");
	readonly contentEl = document.createElement("div");
	constructor(readonly app: unknown) {}
	open(): void {
		Modal.open = this;
		document.body.append(this.titleEl, this.contentEl);
		this.onOpen();
	}
	close(): void {
		if (Modal.open !== this) return;
		Modal.open = null;
		this.onClose();
		this.titleEl.remove();
		this.contentEl.remove();
	}
	onOpen(): void {}
	onClose(): void {}
}
