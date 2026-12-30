import { InkTool } from "./Stroke";
import { defaultColorsFor, normalizeInkColor } from "./InkColor";
import { INK_SIZE_STEPS, clampInkSize } from "./InkSize";

export interface InkPreset {
	tool: InkTool;
	hex: string;
	name: string;
	size: number;
}

export const MAX_PRESETS_PER_TOOL = 4;

function isTool(value: unknown): value is InkTool {
	return value === "pen" || value === "highlighter";
}

export function colorNameFor(tool: InkTool, hex: string): string {
	const hit = defaultColorsFor(tool).find((c) => c.hex.toLowerCase() === hex.toLowerCase());
	return hit ? hit.name : hex;
}

export function sizeWordFor(mult: number): string {
	let best = INK_SIZE_STEPS[0]!;
	for (const step of INK_SIZE_STEPS) {
		if (Math.abs(step.mult - mult) < Math.abs(best.mult - mult) - 1e-9) best = step;
	}
	return best.name;
}

export function presetLabel(preset: InkPreset): string {
	return `${colorNameFor(preset.tool, preset.hex)}, ${sizeWordFor(preset.size)}`;
}

export function normalizeInkPresets(raw: unknown): InkPreset[] {
	if (!Array.isArray(raw)) return [];
	const out: InkPreset[] = [];
	const used: Record<InkTool, number> = { pen: 0, highlighter: 0 };
	for (const item of raw) {
		if (typeof item !== "object" || item === null) continue;
		const rec = item as Record<string, unknown>;
		const tool = rec.tool;
		if (!isTool(tool)) continue;
		if (used[tool] >= MAX_PRESETS_PER_TOOL) continue;
		used[tool] += 1;
		const hex = normalizeInkColor(tool, rec.hex);
		const size = clampInkSize(typeof rec.size === "number" ? rec.size : Number.NaN, tool);
		const name =
			typeof rec.name === "string" && rec.name.trim() !== ""
				? rec.name
				: colorNameFor(tool, hex);
		out.push({ tool, hex, name, size });
	}
	return out;
}

export function presetsFor(list: ReadonlyArray<InkPreset>, tool: InkTool): InkPreset[] {
	return list.filter((p) => p.tool === tool).slice(0, MAX_PRESETS_PER_TOOL);
}

function withSlots(
	list: ReadonlyArray<InkPreset>,
	tool: InkTool,
	slots: ReadonlyArray<InkPreset>
): InkPreset[] {
	const out: InkPreset[] = [];
	let written = false;
	for (const p of list) {
		if (p.tool !== tool) {
			out.push(p);
			continue;
		}
		if (written) continue;
		out.push(...slots);
		written = true;
	}
	if (!written) out.push(...slots);
	return out;
}

export function addPreset(list: ReadonlyArray<InkPreset>, preset: InkPreset): InkPreset[] {
	const mine = presetsFor(list, preset.tool);
	const slots =
		mine.length < MAX_PRESETS_PER_TOOL
			? [...mine, preset]
			: [...mine.slice(0, MAX_PRESETS_PER_TOOL - 1), preset];
	return withSlots(list, preset.tool, slots);
}

export function presetSlotFor(
	list: ReadonlyArray<InkPreset>,
	tool: InkTool,
	index?: number
): number {
	const count = presetsFor(list, tool).length;
	if (index === undefined) return count < MAX_PRESETS_PER_TOOL ? count : MAX_PRESETS_PER_TOOL - 1;
	return Math.max(0, Math.min(index, count, MAX_PRESETS_PER_TOOL - 1));
}

export function addPresetAt(
	list: ReadonlyArray<InkPreset>,
	preset: InkPreset,
	index: number
): InkPreset[] {
	const mine = presetsFor(list, preset.tool);
	const slots = [...mine];
	slots[presetSlotFor(list, preset.tool, index)] = preset;
	return withSlots(list, preset.tool, slots);
}

export function removePreset(
	list: ReadonlyArray<InkPreset>,
	tool: InkTool,
	index: number
): InkPreset[] {
	const mine = presetsFor(list, tool);
	if (index < 0 || index >= mine.length) return [...list];
	return withSlots(
		list,
		tool,
		mine.filter((_, i) => i !== index)
	);
}

export const PRESET_DOT_MIN_PX = 8;
export const PRESET_DOT_MAX_PX = 20;

const SAME_SIZE = 1e-3;

export interface PresetChip {
	index: number;
	hex: string;
	label: string;
	dotPx: number;
	current: boolean;
}

export function presetDotPx(mult: number): number {
	const lo = INK_SIZE_STEPS[0]!.mult;
	const hi = INK_SIZE_STEPS[INK_SIZE_STEPS.length - 1]!.mult;
	const t = Math.min(1, Math.max(0, (mult - lo) / (hi - lo)));
	return Math.round(PRESET_DOT_MIN_PX + t * (PRESET_DOT_MAX_PX - PRESET_DOT_MIN_PX));
}

export function presetChips(
	presets: ReadonlyArray<InkPreset>,
	liveHex: string,
	liveSize: number
): PresetChip[] {
	return presets.map((p, index) => ({
		index,
		hex: p.hex,
		label: presetLabel(p),
		dotPx: presetDotPx(p.size),
		current:
			p.hex.toLowerCase() === liveHex.toLowerCase() &&
			Math.abs(p.size - liveSize) < SAME_SIZE,
	}));
}

export function starReplaces(presets: ReadonlyArray<InkPreset>): boolean {
	return presets.length >= MAX_PRESETS_PER_TOOL;
}

let current: InkPreset[] = [];

export function getInkPresets(): ReadonlyArray<InkPreset> {
	return current;
}

export function setInkPresets(list: ReadonlyArray<InkPreset>): void {
	current = [...list];
}

export function inkPresetsFor(tool: InkTool): InkPreset[] {
	return presetsFor(current, tool);
}

export interface InkPresetActions {
	apply(tool: InkTool, index: number): void;
	star(tool: InkTool, index?: number): void;
	remove(tool: InkTool, index: number): void;
}

let actions: InkPresetActions | null = null;

export function setInkPresetActions(next: InkPresetActions | null): void {
	actions = next;
}

export function applyInkPreset(tool: InkTool, index: number): void {
	actions?.apply(tool, index);
}

export function starInkPreset(tool: InkTool, index?: number): void {
	actions?.star(tool, index);
}

export function forgetInkPreset(tool: InkTool, index: number): void {
	actions?.remove(tool, index);
}
