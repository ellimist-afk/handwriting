import type { InkOp } from "./InkHistory";
import type { InlineInkStore } from "./InlineInkStore";
import { tl } from "../i18n/tl";

type RemoveOp = Extract<InkOp, { type: "remove" }>;
type DeleteKey = "Delete" | "Backspace";

interface DeleteKeyEvent {
	key: string;
	altKey: boolean;
	ctrlKey: boolean;
	metaKey: boolean;
	repeat?: boolean;
	preventDefault(): void;
}

export type DeleteSelectionOutcome =
	| { kind: "deleted"; count: number }
	| { kind: "empty" }
	| { kind: "unmatched"; count: number };

export function lassoDeleteNotice(outcome: DeleteSelectionOutcome): string | null {
	if (outcome.kind === "deleted") return null;
	if (outcome.kind === "empty") return tl("Handwriting: lasso some ink first");
	return tl("Handwriting: could not remove the selected ink - the lasso has been kept");
}

export function removeSelectedInlineStrokes(
	store: InlineInkStore,
	path: string,
	strokeIds: readonly string[]
): RemoveOp | null {
	const removed = store.applyRemove(path, strokeIds);
	if (removed.length === 0) return null;
	return {
		type: "remove",
		path,
		strokes: removed.map((item) => item.stroke),
		indices: removed.map((item) => item.index),
	};
}

export class InlineSelectionDeleteKeys {
	private held: DeleteKey | null = null;

	constructor(
		private readonly hasSelection: () => boolean,
		private readonly removeSelection: () => void
	) {}

	keydown(event: DeleteKeyEvent, editorIdle: () => boolean = () => true): boolean {
		const key = this.deleteKey(event.key);
		if (!key) return false;
		if (this.held === key) {
			if (event.repeat) {
				event.preventDefault();
				return true;
			}
			this.held = null;
		}
		if (event.altKey || event.ctrlKey || event.metaKey || !this.hasSelection() || !editorIdle()) return false;
		this.held = key;
		event.preventDefault();
		this.removeSelection();
		return true;
	}

	keyup(event: DeleteKeyEvent): boolean {
		const key = this.deleteKey(event.key);
		if (!key || this.held !== key) return false;
		this.held = null;
		event.preventDefault();
		return true;
	}

	reset(): void {
		this.held = null;
	}

	private deleteKey(key: string): DeleteKey | null {
		return key === "Delete" || key === "Backspace" ? key : null;
	}
}
