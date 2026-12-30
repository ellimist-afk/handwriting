import { Setting } from "obsidian";
import { MobileTools, type MobileToolsHost } from "../../src/inline/MobileTools";
import { restorePenHardwareEverSeen } from "../../src/inline/PenToolsMode";
import type { ToolbarCorner } from "../../src/inline/ToolbarCorner";
import HandwritingPlugin, { HandwritingSettingTab } from "../../src/main";
import { currentUpdate, startUpdateNotice } from "../../src/update/UpdateNotice";
import { installObsidianDom } from "./obsidianDom";

type Def = { type?: string; heading?: string; cls?: string; name?: string; desc?: string; items?: Def[]; control?: { type: string; key: string }; render?: (setting: Setting) => void };
type Tab = { plugin: unknown; getSettingDefinitions(): Def[]; getControlValue(key: string): unknown };

let strip: MobileTools | null = null;
let recording = false;
const ran: string[] = [];
let gear = (): void => {};
const frames: { box: string; swept: boolean; name: string }[] = [];

const host = (): MobileToolsHost => ({
	exec: (id) => void ran.push(id),
	setPlacement: () => {},
	activeTool: () => "pen",
	eraserOn: () => false,
	eraserWholeStroke: () => false,
	setEraserWholeStroke: () => {},
	lassoOn: () => false,
	spaceOn: () => false,
	panOn: () => false,
	toolColor: () => "#3b7dd8",
	eraserRadiusPx: () => 10,
	setEraserRadiusPx: () => {},
	inkSizeMult: () => 1,
	setInkSizeMult: () => {},
	canUndo: () => true,
	canRedo: () => true,
	canPasteInk: () => true,
	mouseInkOn: () => false,
	armMouseInkQuietly: () => {},
	disarmMouseInkQuietly: () => {},
	toast: () => {},
	recordingOn: () => recording,
	hasInkSelection: () => true,
	paletteFor: () => [],
	pickColor: () => {},
	presetsFor: () => [],
	applyPreset: () => {},
	starPreset: () => {},
	forgetPreset: () => {},
	setEditorFocus: () => {},
	penInksHere: () => true,
	hasTouch: () => false,
});

function mount(corner: ToolbarCorner): void {
	installObsidianDom();
	restorePenHardwareEverSeen();
	const pane = document.body.createDiv({ cls: "pane" });
	pane.style.cssText = "position:absolute;inset:0;";
	strip = new MobileTools(pane, host());
	strip.setCorner(corner);
}

function draw(into: HTMLElement, def: Def, tab: Tab): void {
	const group = into.createDiv("setting-group");
	if (def.heading) group.createDiv("setting-item setting-item-heading").createDiv({ cls: "setting-item-name", text: def.heading });
	if (def.cls) group.addClass(...def.cls.split(" ").filter(Boolean));
	const list = group.createDiv("setting-items");
	for (const item of def.items ?? [def]) {
		const row = new Setting(list).setName(item.name ?? "");
		if (item.desc !== undefined) row.setDesc(item.desc);
		const { control } = item;
		if (control?.type === "toggle") row.addToggle((toggle) => void toggle.setValue(tab.getControlValue(control.key) === true));
		if (item.name === "Update dot") item.render?.(row);
	}
}

function start(): void {
	const kept = new Map<string, unknown>();
	const settings = { checkForUpdates: true };
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	const openTabById = (id: string): { containerEl: HTMLElement } | null => {
		if (id !== "handwriting") return null;
		const containerEl = document.querySelector<HTMLElement>(".modal")!.createDiv("vertical-tab-content");
		const tab = Object.create(HandwritingSettingTab.prototype) as Tab;
		tab.plugin = plugin;
		for (const def of tab.getSettingDefinitions()) draw(containerEl, def, tab);
		return { containerEl };
	};
	Object.assign(plugin, {
		settings,
		manifest: { id: "handwriting", version: "1.6.0" },
		saveSettingsNow: () => {},
		app: {
			loadLocalStorage: (key: string) => kept.get(key),
			saveLocalStorage: (key: string, value: unknown) => kept.set(key, value),
			commands: { removeCommand: () => {} },
			setting: { open: () => void document.body.createDiv("modal"), openTabById },
		},
	});
	gear = () => {
		document.body.createDiv("modal");
		openTabById("handwriting");
	};
	startUpdateNotice(plugin as never);
	const read = (): void => {
		const row = document.querySelector<HTMLElement>(".handwriting-update-row");
		if (row) {
			const { left, top, width, height } = row.getBoundingClientRect();
			frames.push({ box: [left, top, width, height].join(" "), swept: row.classList.contains("is-swept"), name: row.getAnimations().map((run) => (run as CSSAnimation).animationName).join() });
		}
		requestAnimationFrame(read);
	};
	read();
}

function look() {
	const el = strip!.el;
	const face = el.querySelector(".handwriting-mobile-tools-face")!;
	const box = (node: Element) => {
		const { left, top, right, bottom } = node.getBoundingClientRect();
		return { left, top, right, bottom };
	};
	const seen = (node: Element): boolean => node.getBoundingClientRect().width > 0;
	const all = Array.from(document.querySelectorAll<HTMLElement>(".handwriting-recording-dot"));
	const kids = Array.from(face.children);
	const dot = all.find(seen);
	const style = dot ? getComputedStyle(dot) : null;
	return {
		update: currentUpdate(),
		elements: all.length,
		shown: all.filter(seen).length,
		after: kids[kids.indexOf(strip!.recordingDot) - 1]?.className ?? "",
		colour: style?.color ?? "",
		pulse: style?.animationName ?? "",
		name: strip!.recordingDot.querySelector(".handwriting-sr-only")?.textContent ?? "",
		dot: dot ? box(dot) : null,
		grip: box(face.querySelector(".handwriting-tools-grip")!),
		buttons: Array.from(face.querySelectorAll(":scope > button")).filter(seen).map(box),
		strip: box(el),
		notices: Array.from(document.querySelectorAll(".notice"), (n) => n.textContent ?? ""),
		ran: [...ran],
	};
}

const api = {
	mount,
	start,
	look,
	record: (on: boolean): void => {
		recording = on;
		strip!.refreshNow();
	},
	gear: (): void => gear(),
	frames: () => frames.splice(0),
	corner: (corner: ToolbarCorner): void => strip!.setCorner(corner),
	more: (open: boolean): void => strip!.setMoreOpen(open),
	fold: (on: boolean): void => strip!.setCollapsed(on),
	preview: (): number => {
		const pane = document.body.createDiv();
		pane.style.cssText = "position:absolute;inset:0;";
		const measured = new MobileTools(pane, host(), { preview: true });
		measured.layoutOverflow();
		return pane.querySelectorAll(".is-update").length;
	},
};

declare global {
	interface Window {
		__dot: typeof api;
	}
}
window.__dot = api;
