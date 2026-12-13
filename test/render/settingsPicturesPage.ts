// The settings page's two pictures drawn by both painters: the tab's own 1.12 painter, and groups built the way Obsidian 1.15.1's renderer builds them.
import { Setting } from "obsidian";
import { installObsidianDom } from "./obsidianDom";
import HandwritingPlugin, { HandwritingSettingTab } from "../../src/main";

type Def = { type?: string; heading?: string; cls?: string; name?: string; desc?: string | DocumentFragment; items?: Def[]; render?: (setting: Setting, group: HTMLElement) => void };
type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };
export type Choice = Box & { value: string; label: string; word: string; checked: string | null; tab: number };
export type PictureLook = { rowIn: Box; info: Box; picture: Box; choices: Choice[]; caption: string | null; rowScroll: number; rowClient: number };

const PICTURES: Readonly<Record<string, string>> = { "Paper background": "paper", "Toolbar placement": "placement" };
const saves: [string, string][] = [];

function tab(stored: Record<string, string>): { getSettingDefinitions(): Def[]; paint(el: HTMLElement, items: readonly Def[]): void } {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.manifest = { version: "1.5.5" };
	const settings: Record<string, unknown> = { booxMode: false, extendCanvasWhileScrolling: false, ...stored };
	plugin.settings = settings;
	plugin.removeCommand = undefined;
	plugin.app = { commands: { removeCommand: () => {} } };
	const t = Object.create(HandwritingSettingTab.prototype) as ReturnType<typeof tab> & { plugin: unknown; setControlValue(key: string, value: unknown): void };
	t.plugin = plugin;
	// The menu's save, kept: what it applies past the stored value is not this page's to show.
	t.setControlValue = (key, value) => {
		saves.push([key, String(value)]);
		settings[key] = value;
	};
	return t;
}

/** The Toolbar and Page groups holding only their picture row. */
const pictureGroups = (defs: Def[]): Def[] =>
	defs
		.filter((d) => d.type === "group" && (d.items ?? []).some((i) => i.name !== undefined && i.name in PICTURES))
		.map((d) => ({ ...d, items: (d.items ?? []).filter((i) => i.name !== undefined && i.name in PICTURES) }));

/** One group as 1.15.1's SettingGroup and definition renderer build it: heading row, search box, list, each row's render called. */
function group(container: HTMLElement, def: Def): void {
	const groupEl = container.createDiv("setting-group");
	const headerEl = groupEl.createDiv("setting-item setting-item-heading");
	headerEl.createDiv("setting-item-name").setText(def.heading ?? "");
	headerEl.createDiv("setting-item-control");
	groupEl.createDiv("setting-group-search");
	const listEl = groupEl.createDiv("setting-items");
	if (def.cls) groupEl.addClass(...def.cls.split(" ").filter(Boolean));
	for (const item of def.items ?? []) {
		const s = new Setting(listEl).setName(item.name ?? "");
		if (item.desc !== undefined) s.setDesc(item.desc);
		item.render?.(s, groupEl);
	}
}

function build(column: number, stored: Record<string, string>): void {
	installObsidianDom();
	document.body.innerHTML = "";
	saves.length = 0;
	const t = tab(stored);
	const defs = pictureGroups(t.getSettingDefinitions());
	const legacy = document.body.createDiv({ cls: "painter", attr: { id: "p112", style: `width:${column}px` } });
	t.paint(legacy, defs);
	const modern = document.body.createDiv({ cls: "painter", attr: { id: "p113", style: `width:${column}px` } });
	for (const d of defs) group(modern, d);
}

const box = (el: Element): Box => {
	const r = el.getBoundingClientRect();
	return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
};

/** One painter's picture: the row's inner edges, the picture and each button's box, word and state. */
function look(id: string, kind: string): PictureLook {
	const picture = document.querySelector<HTMLElement>(`#${id} .handwriting-picture-${kind}`);
	if (!picture) throw new Error(`no ${kind} picture on ${id}`);
	const row = picture.closest<HTMLElement>(".setting-item")!;
	const rs = getComputedStyle(row);
	const rb = box(row);
	const side = (s: "Left" | "Right"): number => parseFloat(rs[`border${s}Width`]) + parseFloat(rs[`padding${s}`]);
	return {
		rowIn: { ...rb, left: rb.left + side("Left"), right: rb.right - side("Right") },
		info: box(row.querySelector(".setting-item-info")!),
		picture: box(picture),
		choices: Array.from(picture.querySelectorAll<HTMLButtonElement>(".handwriting-picture-choice")).map((b) => ({
			...box(b),
			value: b.dataset.value ?? "",
			label: b.getAttribute("aria-label") ?? "",
			word: b.querySelector(".handwriting-picture-word")?.textContent ?? "",
			checked: b.getAttribute("aria-checked"),
			tab: b.tabIndex,
		})),
		caption: picture.querySelector(".handwriting-picture-caption")?.textContent ?? null,
		rowScroll: row.scrollWidth,
		rowClient: row.clientWidth,
	};
}

declare global {
	interface Window {
		__pictures: { build: typeof build; look: typeof look; saves: () => [string, string][] };
	}
}

window.__pictures = { build, look, saves: () => [...saves] };
