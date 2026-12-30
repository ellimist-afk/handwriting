import { Notice } from "obsidian";
import { routineNoticesVisible } from "../diag/RoutineNotices";
import { InkTool } from "./Stroke";
import {
	InkPreset,
	addPreset,
	addPresetAt,
	presetSlotFor,
	colorNameFor,
	inkPresetsFor,
	presetLabel,
	removePreset,
	setInkPresetActions,
	setInkPresets,
} from "./InkPresets";
import { applyInkColor, getInkColorHex } from "./InkColor";
import {
	applyInkSize,
	getInkSizeMult,
	refreshAllStrips,
	refreshPenToolsAll,
	setInlineEraserMode,
	setInlineLassoMode,
	setInlinePanMode,
	setInlineSpaceMode,
	setInlineTool,
} from "../inline/InkOverlay";
import { markPenSeen } from "../inline/PenToolsMode";
import { ownedNoticeHiders } from "../OwnedNotices";
import { tl } from "../i18n/tl";

export interface InkPresetStore {
	list(): ReadonlyArray<InkPreset>;
	save(next: ReadonlyArray<InkPreset>): void;
}

function ownedPresetNotice(): (message: string, routine?: boolean) => void {
	let notice: Notice | null = null;
	const clear = (): void => {
		if (notice?.messageEl?.isConnected) notice.hide();
		notice = null;
	};
	ownedNoticeHiders.push(clear);
	return (message: string, routine = false) => {
		clear();
		if (routine && !routineNoticesVisible()) return;
		notice = new Notice(message);
	};
}

const sayPreset = ownedPresetNotice();

function pickUpNibFor(tool: InkTool): void {
	markPenSeen();
	refreshPenToolsAll();
	setInlineTool(tool);
	setInlineEraserMode(false);
	setInlineLassoMode(false);
	setInlineSpaceMode(false);
	setInlinePanMode(false);
}

export function livePreset(tool: InkTool): InkPreset {
	const hex = getInkColorHex(tool);
	return { tool, hex, name: colorNameFor(tool, hex), size: getInkSizeMult(tool) };
}

export function installInkPresetActions(store: InkPresetStore): void {
	const write = (next: ReadonlyArray<InkPreset>): void => {
		setInkPresets(next);
		store.save(next);
		refreshAllStrips();
	};
	setInkPresetActions({
		apply: (tool, index) => {
			const preset = inkPresetsFor(tool)[index];
			if (!preset) {
				sayPreset(tl("Handwriting: {tool} preset {index} is empty.", { tool, index: index + 1 }));
				return;
			}
			pickUpNibFor(tool);
			applyInkColor(tool, preset.hex);
			applyInkSize(tool, preset.size);
			refreshAllStrips();
			sayPreset(`Handwriting: ${presetLabel(preset)}`, true);
		},
		star: (tool, index) => {
			const preset = livePreset(tool);
			const list = store.list();
			write(index === undefined ? addPreset(list, preset) : addPresetAt(list, preset, index));
			const slot =
				index === undefined
					? ""
					: `${tool === "pen" ? "Pen" : "Highlighter"} preset ${presetSlotFor(list, tool, index) + 1}: `;
			sayPreset(`Handwriting: starred ${slot}${presetLabel(preset)}`, true);
		},
		remove: (tool, index) => {
			const gone = inkPresetsFor(tool)[index];
			write(removePreset(store.list(), tool, index));
			if (gone) sayPreset(tl("Handwriting: removed {presetLabel}", { presetLabel: presetLabel(gone) }));
		},
	});
}
