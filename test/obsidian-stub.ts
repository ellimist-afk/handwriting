export class Component {}
export function requestUrl(): never { throw new Error("network requests are unavailable in tests"); }
export class Plugin {}
export class PluginSettingTab {}
export class Modal {}
export class Setting {}
export class View {}
export class ItemView {}
export class TextFileView {}
export class MarkdownRenderChild {}
export class MarkdownRenderer {}
export class MarkdownView {}
export class SuggestModal {}
export class FuzzySuggestModal {}
export class Notice {}
export class MenuItem {
	title = "";
	icon = "";
	click: (() => void) | null = null;
	setTitle(title: string): this { this.title = title; return this; }
	setIcon(icon: string): this { this.icon = icon; return this; }
	onClick(fn: () => void): this { this.click = fn; return this; }
}
export class Menu {
	static last: Menu | null = null;
	items: MenuItem[] = [];
	shownAt: { x: number; y: number } | null = null;
	constructor() { Menu.last = this; }
	addItem(fn: (item: MenuItem) => void): this { const item = new MenuItem(); fn(item); this.items.push(item); return this; }
	showAtPosition(at: { x: number; y: number }): this { this.shownAt = { x: at.x, y: at.y }; return this; }
	hide(): this { return this; }
}
export class App {}
export class TFile {}
export class TAbstractFile {}
export class WorkspaceLeaf {}

export class ButtonComponent {}
export class ColorComponent {}
export class ExtraButtonComponent {}

export const Platform = {
	isMobile: false,
	isDesktop: true,
	isIosApp: false,
	isAndroidApp: false,
	isDesktopApp: true,
	isMobileApp: false,
	isPhone: false,
	isTablet: false,
	isMacOS: false,
	isLinux: false,
	isWin: true,
};

export const Keymap = {
	isModEvent: (e?: { button?: number; ctrlKey?: boolean; metaKey?: boolean } | null): "tab" | false => (e && (e.button === 1 || e.ctrlKey || e.metaKey) ? "tab" : false),
};

export const apiVersion = "0.0.0-test";
export const editorEditorField = {};
export const editorInfoField = {};
export const editorLivePreviewField = {};
export function normalizePath(path: string): string {
	return path;
}
export function setIcon(): void {}
export function displayTooltip(): void {}
export function getIcon(): null { return null; }
export function getLanguage(): string { return "en"; }

interface Spot { line: number }
interface Heading { heading: string; level: number; position: { start: Spot; end: Spot } }
export function resolveSubpath(cache: { headings?: Heading[]; blocks?: Record<string, { position: { start: Spot; end: Spot } }> }, subpath: string): object | null {
	const plain = (words: string): string => words.replace(/[!"#$%&()*+,.:;<=>?@^`{|}~/[\]\\\r\n]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
	const names = subpath.split("#").filter((name) => name !== ""), last = names[names.length - 1], headings = cache.headings ?? [];
	if (last === undefined) return null;
	if (last.startsWith("^")) {
		const block = cache.blocks?.[last.slice(1).toLowerCase()];
		return block ? { type: "block", block, start: block.position.start, end: block.position.end } : null;
	}
	let found = 0, level = 0;
	for (const [i, current] of headings.entries()) {
		if (current.level <= level || plain(current.heading) !== plain(names[found]!)) continue;
		level = current.level;
		if (++found < names.length) continue;
		const next = headings.slice(i + 1).find((h) => h.level <= level) ?? null;
		return { type: "heading", current, next, start: current.position.start, end: next?.position.start ?? null };
	}
	return null;
}
