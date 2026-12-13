// The settings page drawn by both painters: the tab's own 1.12 painter, and groups built the way Obsidian 1.15.1's renderer builds them.
import { Setting } from "obsidian";
import { installObsidianDom } from "./obsidianDom";
import HandwritingPlugin, { HandwritingSettingTab } from "../../src/main";

type Def = { type?: string; heading?: string; cls?: string; name?: string; desc?: string | DocumentFragment; items?: Def[]; render?: unknown };
type Painted = { kind: "heading" | "row"; text: string; top: number; bottom: number; size: number };

function tab(): { getSettingDefinitions(): Def[]; paint(el: HTMLElement, items: readonly Def[]): void } {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.manifest = { version: "1.5.5" };
	plugin.settings = { booxMode: false, extendCanvasWhileScrolling: false };
	plugin.removeCommand = undefined;
	plugin.app = { commands: { removeCommand: () => {} } };
	const t = Object.create(HandwritingSettingTab.prototype) as ReturnType<typeof tab> & { plugin: unknown };
	t.plugin = plugin;
	return t;
}

/** Every row's own drawing swapped for nothing: this page reads names and headings only. */
const bare = (defs: Def[]): Def[] =>
	defs.map((d) => (d.items ? { ...d, items: bare(d.items) } : d.render ? { ...d, render: () => {} } : d));

/** One group as 1.15.1's SettingGroup and definition renderer build it: heading row, search box, list; `cls` on the group. */
function group(container: HTMLElement, def: Def): void {
	const groupEl = container.createDiv("setting-group");
	const headerEl = createDiv("setting-item setting-item-heading");
	const headerInnerEl = headerEl.createDiv("setting-item-name");
	headerEl.createDiv("setting-item-control");
	groupEl.createDiv("setting-group-search");
	const listEl = groupEl.createDiv("setting-items");
	if (def.heading) {
		headerInnerEl.setText(def.heading);
		groupEl.prepend(headerEl);
	}
	if (def.cls) groupEl.addClass(...def.cls.split(" ").filter(Boolean));
	for (const item of def.items ?? []) row(listEl, item);
}

function row(container: HTMLElement, def: Def): void {
	const s = new Setting(container).setName(def.name ?? "");
	if (def.desc !== undefined) s.setDesc(def.desc);
}

function build(): void {
	installObsidianDom();
	document.body.innerHTML = "";
	const t = tab();
	const defs = bare(t.getSettingDefinitions());
	const legacy = document.body.createDiv({ cls: "painter", attr: { id: "p112" } });
	t.paint(legacy, defs);
	const modern = document.body.createDiv({ cls: "painter", attr: { id: "p113" } });
	// 1.15.1 wraps each loose top-level row in a group of its own, no heading (live3-0e4ddabf read.json: the version row and the support row).
	for (const d of defs) group(modern, d.type === "group" || d.type === "list" ? d : { type: "group", items: [d] });
}

/** Every heading and row one painter drew, top to bottom, with its name's font size. */
function painted(id: string): Painted[] {
	const root = document.getElementById(id);
	if (!root) throw new Error(`no painter ${id}`);
	return Array.from(root.querySelectorAll<HTMLElement>(".setting-item")).map((el) => {
		const name = el.querySelector<HTMLElement>(".setting-item-name");
		const r = el.getBoundingClientRect();
		return {
			kind: el.classList.contains("setting-item-heading") ? "heading" : "row",
			text: name?.textContent ?? "",
			top: r.top,
			bottom: r.bottom,
			size: name ? parseFloat(getComputedStyle(name).fontSize) : 0,
		};
	});
}

/** The support line on one painter: the group round it, what else that group holds, what is drawn after it, and the space above it. */
function support(id: string): { grouped: boolean; others: string[]; after: number; above: string; gap: number } {
	const root = document.getElementById(id);
	if (!root) throw new Error(`no painter ${id}`);
	const rows = Array.from(root.querySelectorAll<HTMLElement>(".setting-item"));
	const at = rows.findIndex((el) => el.querySelector(".setting-item-name")?.textContent?.startsWith("Handwriting is free") === true);
	if (at < 1) throw new Error(`no support line on ${id}`);
	const el = rows[at]!;
	const group = el.closest<HTMLElement>(".setting-group");
	const inGroup = group !== null && root.contains(group);
	const prev = rows[at - 1]!;
	return {
		grouped: inGroup,
		// Every other row or heading in the same group, or on the painter's open page when no group holds it.
		others: Array.from((inGroup ? group : root).querySelectorAll<HTMLElement>(".setting-item"))
			.filter((other) => other !== el && other.getBoundingClientRect().height > 0)
			.map((other) => other.querySelector(".setting-item-name")?.textContent ?? ""),
		after: rows.length - 1 - at,
		above: prev.querySelector(".setting-item-name")?.textContent ?? "",
		gap: Math.round(el.getBoundingClientRect().top - prev.getBoundingClientRect().bottom),
	};
}

declare global {
	interface Window {
		__labels: { build: typeof build; painted: typeof painted; support: typeof support };
	}
}

window.__labels = { build, painted, support };
