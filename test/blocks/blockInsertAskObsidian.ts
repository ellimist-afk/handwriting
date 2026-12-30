export * from "../obsidian-stub";

export type FocusMove = "right after onOpen" | "on the next frame";

let move: FocusMove = "right after onOpen";

export function setFocusMove(m: FocusMove): void {
	move = m;
}

export class Modal {
	readonly containerEl: HTMLElement;
	readonly modalEl: HTMLElement;
	readonly titleEl: HTMLElement;
	readonly contentEl: HTMLElement;

	constructor(readonly app: unknown) {
		this.containerEl = document.createElement("div");
		this.containerEl.className = "modal-container";
		this.modalEl = this.containerEl.appendChild(document.createElement("div"));
		this.modalEl.className = "modal";
		this.titleEl = this.modalEl.appendChild(document.createElement("div"));
		this.titleEl.className = "modal-title";
		this.contentEl = this.modalEl.appendChild(document.createElement("div"));
		this.contentEl.className = "modal-content";
	}

	open(): void {
		document.body.appendChild(this.containerEl);
		const toFirstButton = (): void => this.modalEl.querySelector("button")?.focus();
		if (move === "on the next frame") requestAnimationFrame(toFirstButton);
		this.onOpen();
		if (move === "right after onOpen") toFirstButton();
	}

	close(): void {
		this.containerEl.remove();
		this.onClose();
	}

	onOpen(): void {}

	onClose(): void {}
}
