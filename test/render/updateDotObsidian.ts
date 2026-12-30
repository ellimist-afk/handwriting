import { Setting as Row } from "./settingsLabelsObsidian";
export * from "./settingsLabelsObsidian";

declare global {
	interface Window {
		__files: Record<string, unknown>;
		__asked: string[];
	}
}

export const apiVersion = "1.15.1";

export async function requestUrl(url: string): Promise<{ status: number; json: unknown }> {
	(window.__asked ??= []).push(url);
	const json = window.__files?.[url.split("/").at(-1)!];
	if (json === undefined) throw new Error("offline");
	return { status: 200, json };
}

export class Notice {
	readonly noticeEl: HTMLElement;
	constructor(text: string) {
		const box = document.querySelector<HTMLElement>(".notice-container") ?? document.body.createDiv("notice-container");
		this.noticeEl = box.createDiv("notice");
		this.noticeEl.createDiv({ cls: "notice-message", text });
	}
	hide(): void {
		this.noticeEl.remove();
	}
}

type Toggle = { setValue(on: boolean): Toggle; onChange(fn: (on: boolean) => void): Toggle };

export class Setting extends Row {
	override addToggle(cb: (toggle: never) => void): this {
		this.settingEl.addClass("mod-toggle");
		const el = this.controlEl.createDiv("checkbox-container");
		el.createEl("input", { attr: { type: "checkbox", tabindex: "0" } });
		let changed = (_on: boolean): void => {};
		const toggle: Toggle = {
			setValue: (on) => {
				el.toggleClass("is-enabled", on);
				return toggle;
			},
			onChange: (fn) => {
				changed = fn;
				return toggle;
			},
		};
		el.addEventListener("click", () => {
			const on = !el.classList.contains("is-enabled");
			el.toggleClass("is-enabled", on);
			changed(on);
		});
		cb(toggle as never);
		return this;
	}
}
