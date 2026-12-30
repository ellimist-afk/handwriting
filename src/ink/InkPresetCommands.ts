import { InkTool } from "./Stroke";
import { MAX_PRESETS_PER_TOOL } from "./InkPresets";
import { applyInkPreset, starInkPreset } from "./InkPresets";
import { tl } from "../i18n/tl";

export interface PresetCommand {
	id: string;
	name: string;
	tool: InkTool;
	index: number;
	kind: "apply" | "save";
}

const TOOL_WORD: Record<InkTool, string> = { pen: tl("Pen"), highlighter: tl("Highlighter") };

export const PRESET_COMMANDS: ReadonlyArray<PresetCommand> = (
	["pen", "highlighter"] as const
).flatMap((tool) => {
	const slots = Array.from({ length: MAX_PRESETS_PER_TOOL }, (_, i) => i);
	return [
		...slots.map(
			(index): PresetCommand => ({
				id: `ink-preset-${tool}-${index + 1}`,
				name: tl("{TOOL_WORD} preset {index}", { TOOL_WORD: TOOL_WORD[tool], index: index + 1 }),
				tool,
				index,
				kind: "apply",
			})
		),
		...slots.map(
			(index): PresetCommand => ({
				id: `ink-preset-save-${tool}-${index + 1}`,
				name: tl("Save current {tool} as preset {index}", { tool, index: index + 1 }),
				tool,
				index,
				kind: "save",
			})
		),
	];
});

export interface PresetCommandHost {
	addCommand(command: { id: string; name: string; callback: () => void }): unknown;
}

export function registerInkPresetCommands(plugin: PresetCommandHost): void {
	for (const entry of PRESET_COMMANDS) {
		plugin.addCommand({
			id: entry.id,
			name: entry.name,
			callback: () => {
				if (entry.kind === "apply") applyInkPreset(entry.tool, entry.index);
				else starInkPreset(entry.tool, entry.index);
			},
		});
	}
}
