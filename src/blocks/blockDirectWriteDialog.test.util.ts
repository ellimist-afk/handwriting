import type { TFile } from "obsidian";

export const ui = {
	file: null as TFile | null,
	modal: null as { close(): void } | null,
	open: false,
	buttons: [] as Array<{ text: string; disabled: boolean; click(): void }>,
	text: [] as string[],
	notices: [] as string[],
	renders: 0,
};

export async function rigObsidian(original: () => Promise<typeof import("obsidian")>): Promise<Record<string, unknown>> {
	const stub = await original();
	const { StateField } = await import("@codemirror/state");
	class Element {
		disabled = false;
		onclick?: () => void;
		constructor(readonly text = "") {}
		empty(): void {
			ui.buttons = [];
			ui.text = [];
			ui.renders++;
		}
		createDiv(o: { text?: string } = {}): Element {
			return this.createEl("div", o);
		}
		createSpan(o: { text?: string } = {}): Element {
			return this.createEl("span", o);
		}
		createEl(tag: string, o: { text?: string } = {}): Element {
			const el = new Element(o.text);
			if (o.text) ui.text.push(o.text);
			if (tag === "button") ui.buttons.push(el);
			return el;
		}
		addEventListener(event: string, fn: () => void): void {
			if (event === "click") this.onclick = fn;
		}
		setAttribute(k: string): void {
			if (k === "disabled") this.disabled = true;
		}
		removeAttribute(k: string): void {
			if (k === "disabled") this.disabled = false;
		}
		click(): void {
			if (!this.disabled && ui.open) this.onclick?.();
		}
	}
	return {
		...stub,
		Platform: { ...stub.Platform, isDesktopApp: true, isMacOS: false },
		editorInfoField: StateField.define({ create: () => ({ file: ui.file }), update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => true, update: (v) => v }),
		Modal: class {
			contentEl = new Element();
			setTitle(): void {}
			open(): void {
				ui.modal = this as unknown as { close(): void };
				ui.open = true;
				void (this as unknown as { onOpen(): unknown }).onOpen();
			}
			close(): void {
				(this as unknown as { onClose(): void }).onClose();
				ui.open = false;
			}
		},
		Notice: class {
			constructor(s: string) {
				ui.notices.push(s);
			}
			hide(): void {}
		},
	};
}
