import type { TFile } from "obsidian";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import { instances } from "../inline/InkOverlayRegistry";
import { inkClipboardMarker } from "../inline/InkClipboard";

const pending = new WeakMap<InkOverlayPlugin, () => { former: string; file: TFile } | undefined>();

export function releasedTarget(overlay: InkOverlayPlugin, path: string, former: string, current: () => TFile | null): void {
	const marker = inkClipboardMarker();
	if (!marker || !overlay.container || overlay.filePath() !== path || overlay.destroyed) return;
	const doc = overlay.view.state.doc, revision = overlay.selection.revision;
	const container = overlay.container;
	const take = () => {
		if (!instances.has(overlay) || overlay.destroyed || overlay.container !== container ||
			overlay.view.state.doc !== doc || overlay.filePath() !== path || overlay.selection.revision !== revision ||
			overlay.penBlock || overlay.blockSelectionTag || overlay.blockContact || overlay.builder ||
			inkClipboardMarker() !== marker) return;
		const file = current();
		if (file?.path === path && file.extension === "md") return { former, file };
	};
	pending.set(overlay, take);
	void Promise.resolve().then(() => {
		if (pending.get(overlay) === take) pending.delete(overlay);
	});
}

export function takeReleasedTarget(overlay: InkOverlayPlugin): { former: string; file: TFile } | undefined {
	const take = pending.get(overlay);
	pending.delete(overlay);
	return take?.();
}
