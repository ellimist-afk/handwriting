import type { Setting } from "obsidian";
import { toolbarAnchorColumn, toolbarAnchorRow, type ToolbarRowCorner } from "../inline/ToolbarCorner";

export interface PictureChoice {
	readonly value: string;
	readonly label: string;
}

export function choicesOf(options: Readonly<Record<string, string>>): PictureChoice[] {
	return Object.entries(options).map(([value, label]) => ({ value, label }));
}

const ROWS = ["top", "middle", "bottom"] as const;
const COLUMNS = ["left", "center", "right"] as const;

export function inReadingOrder(choices: readonly PictureChoice[]): PictureChoice[] {
	return [...choices].sort((a, b) => spot(a.value) - spot(b.value));
}

function spot(value: string): number {
	const corner = value as ToolbarRowCorner;
	return ROWS.indexOf(toolbarAnchorRow(corner)) * 3 + COLUMNS.indexOf(toolbarAnchorColumn(corner));
}

export interface PictureOptions {
	readonly kind: "paper" | "placement";
	readonly choices: readonly PictureChoice[];
	readonly columns: number;
	readonly read: () => unknown;
	readonly save: (value: string) => void;
}

export function renderPicture(setting: Setting, opts: PictureOptions): HTMLElement {
	const row = setting.settingEl;
	row.addClass("handwriting-picture-row");
	row.querySelector(".handwriting-picture")?.remove();
	const group = setting.controlEl.createDiv({ cls: "handwriting-picture", attr: { role: "radiogroup" } });
	group.addClass(`handwriting-picture-${opts.kind}`);
	const name = row.querySelector(".setting-item-name");
	if (name?.textContent) group.setAttribute("aria-label", name.textContent);
	let returnRow = 1;
	const buttons = opts.choices.map((choice) => {
		const edge = choice.value.endsWith("-edge");
		const button = group.createEl("button", {
			cls: "handwriting-picture-choice",
			attr: { type: "button", role: "radio", "data-value": choice.value, "aria-label": choice.label, title: choice.label },
		});
		if (opts.kind === "paper") {
			button.createSpan({ cls: "handwriting-paper-swatch", attr: { "data-paper": choice.value, "aria-hidden": "true" } });
			button.createSpan({ cls: "handwriting-picture-word", text: choice.label, attr: { "aria-hidden": "true" } });
		} else {
			if (!edge) {
				const corner = choice.value as ToolbarRowCorner;
				button.setAttribute("data-row", toolbarAnchorRow(corner));
				button.setAttribute("data-column", toolbarAnchorColumn(corner));
			}
			button.createSpan({ cls: "handwriting-picture-bar", attr: { "aria-hidden": "true" } });
		}
		button.addEventListener("click", () => {
			returnRow = 1;
			pick(choice.value);
		});
		return button;
	});
	const caption = opts.kind === "placement" ? group.createDiv({ cls: "handwriting-picture-caption", attr: { "aria-hidden": "true" } }) : null;

	const show = (): void => {
		const stored = String(opts.read());
		const at = opts.choices.findIndex((c) => c.value === stored);
		buttons.forEach((b, i) => {
			b.setAttribute("aria-checked", String(i === at));
			b.tabIndex = i === Math.max(0, at) ? 0 : -1;
			b.toggleClass("is-checked", i === at);
		});
		caption?.setText(at < 0 ? "" : opts.choices[at]!.label);
	};
	const pick = (value: string): void => {
		if (String(opts.read()) !== value) opts.save(value);
		show();
	};
	group.addEventListener("keydown", (e: KeyboardEvent) => {
		if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
		const from = buttons.indexOf(e.target as HTMLButtonElement);
		if (from < 0) return;
		const to = opts.kind === "placement"
			? placementMove(e.key, from, returnRow)
			: moveTo(e.key, from, opts.choices.length, opts.columns);
		if (to === null) return;
		e.preventDefault();
		if (from < 9 && to >= 9) returnRow = Math.floor(from / 3);
		pick(opts.choices[to]!.value);
		buttons[to]!.focus();
	});
	show();
	return group;
}

function placementMove(key: string, from: number, row: number): number | null {
	if (key === "Home" || key === "End") return moveTo(key, from, 9, 3);
	if (from >= 9) {
		if (from === 9 && key === "ArrowRight") return row * 3;
		if (from === 10 && key === "ArrowLeft") return row * 3 + 2;
		return key.startsWith("Arrow") ? from : null;
	}
	if (key === "ArrowLeft" && from % 3 === 0) return 9;
	if (key === "ArrowRight" && from % 3 === 2) return 10;
	return moveTo(key, from, 9, 3);
}

export function moveTo(key: string, from: number, count: number, columns: number): number | null {
	const line = columns < count ? columns : 1;
	const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -line, ArrowDown: line };
	if (key === "Home") return 0;
	if (key === "End") return count - 1;
	if (!(key in step)) return null;
	const to = from + step[key]!;
	if (to < 0 || to >= count) return from;
	if ((key === "ArrowLeft" || key === "ArrowRight") && line > 1 && Math.floor(to / line) !== Math.floor(from / line)) return from;
	return to;
}
