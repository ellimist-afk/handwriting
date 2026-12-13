/** The settings page's two pictures: Paper background as four tiles, Toolbar placement as nine spots. */
import type { Setting } from "obsidian";
import { toolbarAnchorColumn, toolbarAnchorRow, type ToolbarCorner } from "../inline/ToolbarCorner";

/** One button in a picture: the stored value it saves and the option word that names it. */
export interface PictureChoice {
	readonly value: string;
	readonly label: string;
}

/** A menu's options as picture choices, in the menu's order. */
export function choicesOf(options: Readonly<Record<string, string>>): PictureChoice[] {
	return Object.entries(options).map(([value, label]) => ({ value, label }));
}

const ROWS = ["top", "middle", "bottom"] as const;
const COLUMNS = ["left", "center", "right"] as const;

/** Placement choices read left to right, top to bottom. */
export function inReadingOrder(choices: readonly PictureChoice[]): PictureChoice[] {
	return [...choices].sort((a, b) => spot(a.value) - spot(b.value));
}

function spot(value: string): number {
	const corner = value as ToolbarCorner;
	return ROWS.indexOf(toolbarAnchorRow(corner)) * 3 + COLUMNS.indexOf(toolbarAnchorColumn(corner));
}

/** What a picture needs from its row: the choices, how many sit on a line, and the row's own read and save. */
export interface PictureOptions {
	readonly kind: "paper" | "placement";
	readonly choices: readonly PictureChoice[];
	readonly columns: number;
	readonly read: () => unknown;
	readonly save: (value: string) => void;
}

/** Draws the picture in the row's control spot, where its menu was: one radio button per choice, the stored one checked. */
export function renderPicture(setting: Setting, opts: PictureOptions): HTMLElement {
	const row = setting.settingEl;
	row.addClass("handwriting-picture-row");
	row.querySelector(".handwriting-picture")?.remove();
	const group = setting.controlEl.createDiv({ cls: "handwriting-picture", attr: { role: "radiogroup" } });
	group.addClass(`handwriting-picture-${opts.kind}`);
	const name = row.querySelector(".setting-item-name");
	if (name?.textContent) group.setAttribute("aria-label", name.textContent);
	const buttons = opts.choices.map((choice) => {
		const button = group.createEl("button", {
			cls: "handwriting-picture-choice",
			attr: { type: "button", role: "radio", "aria-label": choice.label, title: choice.label, "data-value": choice.value },
		});
		if (opts.kind === "paper") {
			button.createSpan({ cls: "handwriting-paper-swatch", attr: { "data-paper": choice.value, "aria-hidden": "true" } });
			button.createSpan({ cls: "handwriting-picture-word", text: choice.label, attr: { "aria-hidden": "true" } });
		} else {
			const corner = choice.value as ToolbarCorner;
			button.setAttribute("data-row", toolbarAnchorRow(corner));
			button.setAttribute("data-column", toolbarAnchorColumn(corner));
			button.createSpan({ cls: "handwriting-picture-bar", attr: { "aria-hidden": "true" } });
		}
		button.addEventListener("click", () => pick(choice.value));
		return button;
	});
	const caption = opts.kind === "placement" ? group.createDiv({ cls: "handwriting-picture-caption", attr: { "aria-hidden": "true" } }) : null;

	/** Shows the row's stored value: that button checked and the one in the tab order. */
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
		// A key held with Alt, Ctrl, Cmd or Shift belongs to the app or the system, never to the picture.
		if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
		const from = buttons.indexOf(e.target as HTMLButtonElement);
		if (from < 0) return;
		const to = moveTo(e.key, from, opts.choices.length, opts.columns);
		if (to === null) return;
		e.preventDefault();
		pick(opts.choices[to]!.value);
		buttons[to]!.focus();
	});
	show();
	return group;
}

/** Where an arrow, Home or End key goes from one button, or null for any other key. Stops at the edges. */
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
