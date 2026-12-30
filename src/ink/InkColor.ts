import { InkTool } from "./Stroke";

export interface InkColorChoice {
	readonly name: string;
	readonly hex: string;
	readonly title?: string;
}

export const PEN_COLORS: ReadonlyArray<InkColorChoice> = [
	{ name: "blue", hex: "#2f6de0" },
	{ name: "black", hex: "#000000" },
	{ name: "graphite", hex: "#5f6673" },
	{ name: "white", hex: "#f4f4f2" },
	{ name: "red", hex: "#cf3040" },
	{ name: "orange", hex: "#de6b12" },
	{ name: "green", hex: "#12873d" },
	{ name: "purple", hex: "#7a4bbd" },
];

export const HIGHLIGHTER_COLORS: ReadonlyArray<InkColorChoice> = [
	{ name: "yellow", hex: "#ffd60a" },
	{ name: "green", hex: "#a9e34b" },
	{ name: "pink", hex: "#ff6b9d" },
	{ name: "blue", hex: "#3bc9db" },
	{ name: "orange", hex: "#ffa94d" },
];

let persistColor: ((tool: InkTool, hex: string) => void) | null = null;
export function setPersistInkColor(fn: (tool: InkTool, hex: string) => void): void {
	persistColor = fn;
}

export function applyInkColor(tool: InkTool, hex: string): void {
	setInkColorHex(tool, hex);
	persistColor?.(tool, hex);
}

export function defaultColorsFor(tool: InkTool): ReadonlyArray<InkColorChoice> {
	return tool === "highlighter" ? HIGHLIGHTER_COLORS : PEN_COLORS;
}

function slotChoice(tool: InkTool, index: number, hex: string): InkColorChoice {
	const d = defaultColorsFor(tool)[index]!;
	return { name: d.name, hex, title: hex === d.hex ? d.name : `${d.name} ${hex}` };
}

const live: Record<InkTool, InkColorChoice[]> = {
	pen: PEN_COLORS.map((c, i) => slotChoice("pen", i, c.hex)),
	highlighter: HIGHLIGHTER_COLORS.map((c, i) => slotChoice("highlighter", i, c.hex)),
};

export function colorsFor(tool: InkTool): ReadonlyArray<InkColorChoice> {
	return live[tool];
}

export const HEX_RE = /^#[0-9a-f]{6}$/i;

export function normalizeInkColor(tool: InkTool, value: unknown): string {
	if (typeof value === "string" && HEX_RE.test(value)) return value.toLowerCase();
	return defaultColorsFor(tool)[0]!.hex;
}

export function normalizeInkPalette(tool: InkTool, value: unknown): string[] {
	const slots = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
	return defaultColorsFor(tool).map((d, i) => {
		const v = slots[String(i)];
		return typeof v === "string" && HEX_RE.test(v) ? v.toLowerCase() : d.hex;
	});
}

export function setInkPalette(tool: InkTool, value: unknown): void {
	const hexes = normalizeInkPalette(tool, value);
	live[tool] = hexes.map((hex, i) => slotChoice(tool, i, hex));
}

export function setInkPaletteSlot(tool: InkTool, index: number, hex: unknown): string {
	const slot = live[tool][index];
	if (!slot) return selected[tool];
	const next = normalizeInkPalette(tool, { [index]: hex })[index]!;
	live[tool] = live[tool].map((c, i) => (i === index ? slotChoice(tool, i, next) : c));
	if (selected[tool] === slot.hex) selected[tool] = next;
	return selected[tool];
}

export function inkColorLabel(tool: InkTool, index: number): string {
	const slot = live[tool][index];
	const d = defaultColorsFor(tool)[index];
	if (!slot || !d) return "";
	return slot.hex === d.hex ? d.name : slot.hex;
}

export function inkColorTitle(tool: InkTool, index: number): string {
	return live[tool][index]?.title ?? "";
}

const cycledSlot: Record<InkTool, number> = { pen: -1, highlighter: -1 };

export function nextInkColor(tool: InkTool, currentHex: string): InkColorChoice {
	const palette = colorsFor(tool);
	const hex = currentHex.toLowerCase();
	const last = cycledSlot[tool];
	const i = palette[last]?.hex.toLowerCase() === hex ? last : palette.findIndex((c) => c.hex.toLowerCase() === hex);
	cycledSlot[tool] = (i + 1) % palette.length;
	return palette[cycledSlot[tool]]!;
}

const selected: Record<InkTool, string> = {
	pen: PEN_COLORS[0]!.hex,
	highlighter: HIGHLIGHTER_COLORS[0]!.hex,
};

export function getInkColorHex(tool: InkTool): string {
	return selected[tool];
}

let colorChanged: ((tool: InkTool) => void) | null = null;
export function setInkColorChangeListener(fn: ((tool: InkTool) => void) | null): void {
	colorChanged = fn;
}

export function setInkColorHex(tool: InkTool, hex: unknown): string {
	const was = selected[tool];
	selected[tool] = typeof hex === "string" && HEX_RE.test(hex) ? hex.toLowerCase() : live[tool][0]!.hex;
	if (selected[tool] !== was) colorChanged?.(tool);
	return selected[tool];
}
