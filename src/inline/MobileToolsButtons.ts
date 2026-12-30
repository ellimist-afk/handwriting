import { deviceHasNeverSeenAPen, penHardwareEverSeen, penHardwareSeen } from "./PenToolsMode";
import { mouseDrawsFromLitTool, toolIsLit } from "./MouseInk";
import { penOnlyEnabled } from "./PenOnlyTouch";
import type { MobileToolsHost } from "./MobileTools";
import { tl } from "../i18n/tl";

const tipInks = (h: MobileToolsHost): boolean =>
	!h.eraserOn() && !h.lassoOn() && !h.spaceOn() && !h.panOn();

const penDrawsHere = (h: MobileToolsHost): boolean => penHardwareSeen() && h.penInksHere();

const fingerDrawsHere = (h: MobileToolsHost): boolean =>
	(h.fingerInkAvailable?.() ?? false) && toolIsLit(h.penInksHere());

const pickedOnPenDevice = (h: MobileToolsHost): boolean => penHardwareEverSeen() && toolIsLit(h.penInksHere());

export const nibInkColor = (hex: string): string => `color-mix(in srgb, ${hex} 70%, var(--text-normal))`;

export const nibIsLit = (h: MobileToolsHost, tool: "pen" | "highlighter"): boolean =>
	tipInks(h) &&
	h.activeTool() === tool &&
	(penDrawsHere(h) || fingerDrawsHere(h) || mouseDrawsHere(h) || pickedOnPenDevice(h));

export const mouseDrawsHere = (h: MobileToolsHost): boolean =>
	h.penInksHere() &&
	(h.mouseInkOn() || mouseDrawsFromLitTool(deviceHasNeverSeenAPen(), toolIsLit(h.penInksHere())));

export interface ButtonSpec {
	icon: string;
	glyph: string;
	label: string;
	commandId: string;
	shownOn?: (host: MobileToolsHost) => boolean;
	isActive?: (host: MobileToolsHost) => boolean;
	isLit?: (host: MobileToolsHost) => boolean;
	isEnabled?: (host: MobileToolsHost) => boolean;
	inkTool?: "pen" | "highlighter";
	startsGroup?: boolean;
	startsInTray?: boolean;
}

export const PEN_INK_TOGGLE = "handwriting:pen-ink-toggle";

export const PEN_ONLY_TOGGLE = "handwriting:pen-only-toggle";

export const INSERT_BLOCK = "handwriting:insert-block";

export const BUTTONS: ButtonSpec[] = [
	{
		icon: "pen",
		glyph: "P",
		label: tl("Pen"),
		commandId: "handwriting:inline-tool-pen",
		isActive: (h) => tipInks(h) && h.activeTool() === "pen",
		isLit: (h) => nibIsLit(h, "pen"),
		inkTool: "pen",
	},
	{
		icon: "highlighter",
		glyph: "H",
		label: tl("Highlighter"),
		commandId: "handwriting:inline-tool-highlighter",
		isActive: (h) => tipInks(h) && h.activeTool() === "highlighter",
		isLit: (h) => nibIsLit(h, "highlighter"),
		inkTool: "highlighter",
	},
	{
		icon: "eraser",
		glyph: "E",
		label: tl("Eraser"),
		commandId: "handwriting:inline-tool-eraser",
		isActive: (h) => h.eraserOn(),
		startsGroup: true,
	},
	{
		icon: "lasso",
		glyph: "L",
		label: tl("Lasso"),
		commandId: "handwriting:inline-tool-lasso",
		isActive: (h) => h.lassoOn(),
	},
	{
		icon: "unfold-vertical",
		glyph: "S",
		label: tl("Insert space"),
		commandId: "handwriting:inline-tool-space",
		isActive: (h) => h.spaceOn(),
	},
	{
		icon: "hand",
		glyph: "M",
		label: tl("Pan"),
		commandId: "handwriting:inline-tool-pan",
		isActive: (h) => h.panOn(),
	},
	{
		icon: "keyboard",
		glyph: "K",
		label: tl("Keyboard mode (pen input off)"),
		commandId: PEN_INK_TOGGLE,
		shownOn: (h) => penHardwareEverSeen() || (h.fingerInkAvailable?.() ?? false),
		isActive: (h) => !h.penInksHere(),
	},
	{
		icon: "pointer-off",
		glyph: "T",
		label: tl("Pen only mode (touch off)"),
		commandId: PEN_ONLY_TOGGLE,
		shownOn: () => penHardwareEverSeen(),
		isActive: () => penOnlyEnabled(),
	},
	{
		icon: "trash-2",
		glyph: "D",
		label: tl("Delete selection"),
		startsGroup: true,
		commandId: "handwriting:delete-selected-ink",
		isEnabled: (h) => h.hasInkSelection(),
	},
	{
		icon: "copy",
		glyph: "Cp",
		label: tl("Lasso: copy selection"),
		commandId: "handwriting:copy-selected-ink",
		isEnabled: (h) => h.canCopyInkSelection?.() ?? h.hasInkSelection(),
	},
	{
		icon: "clipboard-paste",
		glyph: "V",
		label: tl("Lasso: paste"),
		commandId: "handwriting:paste-ink",
		isEnabled: (h) => h.canPasteInk(),
	},
	{
		icon: "undo-2",
		glyph: "U",
		label: tl("Undo"),
		commandId: "editor:undo",
		isEnabled: (h) => h.canUndo(),
		startsGroup: true,
	},
	{ icon: "redo-2", glyph: "R", label: tl("Redo"), commandId: "editor:redo", isEnabled: (h) => h.canRedo() },
	{
		icon: "square-pen",
		glyph: "B",
		label: tl("Insert handwriting block"),
		commandId: INSERT_BLOCK,
		shownOn: (h) => h.canInsertBlock !== undefined,
		isEnabled: (h) => h.canInsertBlock?.() ?? false,
		startsInTray: true,
	},
];

export function startsInTray(commandId: string): boolean {
	for (const spec of BUTTONS) {
		if (spec.commandId === commandId) return spec.startsInTray === true;
	}
	return false;
}

export const DEFAULT_FOLD_ORDER: readonly string[] = [
	PEN_ONLY_TOGGLE,
	"editor:redo",
	"handwriting:inline-tool-pan",
	PEN_INK_TOGGLE,
	"handwriting:paste-ink",
	"handwriting:copy-selected-ink",
	"handwriting:inline-tool-space",
];

export function normalizeFoldOrder(raw: unknown): string[] {
	const demotable = new Set(DEFAULT_FOLD_ORDER);
	const out: string[] = [];
	if (Array.isArray(raw)) {
		for (const value of raw) {
			if (typeof value !== "string") continue;
			if (!demotable.has(value)) continue;
			if (out.includes(value)) continue;
			out.push(value);
		}
	}
	if (!out.includes(PEN_ONLY_TOGGLE)) out.unshift(PEN_ONLY_TOGGLE);
	for (const id of DEFAULT_FOLD_ORDER) if (!out.includes(id)) out.push(id);
	return out;
}

export interface StripButtonFace {
	commandId: string;
	icon: string;
	glyph: string;
	label: string;
	inkTool?: "pen" | "highlighter";
}

const faceOf = (spec: ButtonSpec): StripButtonFace => ({
	commandId: spec.commandId,
	icon: spec.icon,
	glyph: spec.glyph,
	label: spec.label,
	inkTool: spec.inkTool,
});

export function stripButtonFace(commandId: string): StripButtonFace | null {
	const spec = BUTTONS.find((b) => b.commandId === commandId);
	return spec ? faceOf(spec) : null;
}

export function stripBuildsButton(commandId: string, host: MobileToolsHost): boolean {
	const spec = BUTTONS.find((b) => b.commandId === commandId);
	return spec !== undefined && (spec.shownOn?.(host) ?? true);
}

export function carriesPenOnly(supported: ReadonlySet<string> | undefined): boolean {
	return supported === undefined || supported.has(PEN_ONLY_TOGGLE);
}

export function offToolbarId(order: readonly string[], host: MobileToolsHost): string | null {
	if (!penHardwareEverSeen()) return null;
	for (const id of order) {
		for (const spec of BUTTONS) {
			if (spec.commandId !== id) continue;
			if (spec.shownOn?.(host) ?? true) return id;
			break;
		}
	}
	return null;
}

export const FIXED_TOOL_IDS: readonly string[] = [
	"handwriting:inline-tool-pen",
	"handwriting:inline-tool-highlighter",
	"handwriting:inline-tool-eraser",
	"handwriting:inline-tool-lasso",
];

export const TOOLBAR_END_SLOTS = 2;

export const TOOLBAR_BLOCKS_CAP = 32;

export interface ToolbarBlocks {
	middle: string[];
	end: string[];
}

export function normalizeToolbarBlocks(raw: unknown): ToolbarBlocks | null {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
	const { middle, end } = raw as { middle?: unknown; end?: unknown };
	if (!Array.isArray(middle) || !Array.isArray(end)) return null;
	const seen = new Set<string>(FIXED_TOOL_IDS);
	const keep = (list: unknown[]): string[] => {
		const out: string[] = [];
		for (const value of list) {
			if (typeof value !== "string" || seen.has(value)) continue;
			seen.add(value);
			out.push(value);
		}
		return out;
	};
	const m = keep(middle);
	const e = keep(end);
	const out: ToolbarBlocks = { middle: [...m, ...e.slice(TOOLBAR_END_SLOTS)], end: e.slice(0, TOOLBAR_END_SLOTS) };
	const room = TOOLBAR_BLOCKS_CAP - out.end.length;
	if (out.middle.length > room) out.middle = out.middle.slice(0, Math.max(0, room));
	return out;
}

export function movableIds(placedOnly = false): string[] {
	const out: string[] = [];
	for (const spec of BUTTONS) {
		if (FIXED_TOOL_IDS.includes(spec.commandId)) continue;
		if (placedOnly && spec.startsInTray) continue;
		out.push(spec.commandId);
	}
	return out;
}

export function derivedToolbarBlocks(off: string | null, order: readonly string[], shows: (id: string) => boolean): ToolbarBlocks {
	let list = movableIds(true);
	if (off !== null) {
		list = list.filter((id) => id !== PEN_ONLY_TOGGLE);
		if (off !== PEN_ONLY_TOGGLE) list = list.map((id) => (id === off ? PEN_ONLY_TOGGLE : id));
	}
	const folds = new Set(order);
	const refill = [...order].reverse().filter((id) => list.includes(id) && shows(id));
	let next = 0;
	list = list.map((id) => (folds.has(id) && shows(id) ? (refill[next++] ?? id) : id));
	return cutToolbarRow(list);
}

export function trayIds(blocks: ToolbarBlocks): string[] {
	return movableIds().filter((id) => !blocks.middle.includes(id) && !blocks.end.includes(id));
}

export function cutToolbarRow(row: readonly string[]): ToolbarBlocks {
	const cut = Math.max(0, row.length - TOOLBAR_END_SLOTS);
	return { middle: row.slice(0, cut), end: row.slice(cut) };
}

export type BlockSpot = { zone: "row"; index: number } | { zone: "tray" };

export function moveBlock(blocks: ToolbarBlocks, id: string, to: BlockSpot): ToolbarBlocks {
	if (FIXED_TOOL_IDS.includes(id)) return { middle: [...blocks.middle], end: [...blocks.end] };
	const row = [...blocks.middle, ...blocks.end].filter((x) => x !== id);
	if (to.zone === "row") row.splice(Math.max(0, Math.min(to.index, row.length)), 0, id);
	return cutToolbarRow(row);
}

export function sameToolbarBlocks(a: ToolbarBlocks | null, b: ToolbarBlocks | null): boolean {
	if (a === null || b === null) return a === b;
	const same = (x: string[], y: string[]): boolean => x.length === y.length && x.every((id, i) => id === y[i]);
	return same(a.middle, b.middle) && same(a.end, b.end);
}

export const NEVER_FOLDING_FACES: readonly StripButtonFace[] = BUTTONS.filter(
	(spec) => !DEFAULT_FOLD_ORDER.includes(spec.commandId) && spec.startsInTray !== true
).map(faceOf);
