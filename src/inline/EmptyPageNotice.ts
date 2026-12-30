import type { InkPresence } from "./InlineInkStore";
import { tl } from "../i18n/tl";

export type EmptyPageTool = "erase" | "select";

export function emptyPageNoticeText(
	presence: InkPresence,
	kind: EmptyPageTool
): string | null {
	if (presence !== "none") return null;
	return kind === "erase"
		? tl("Handwriting: no ink on the page to erase")
		: tl("Handwriting: no ink on the page to select");
}

export function inkChangeRearmsNotice(presence: InkPresence): boolean {
	return presence === "ink";
}

export class EmptyPageNoticeGate {
	private said = new Set<string>();

	private static key(path: string, kind: EmptyPageTool): string {
		return `${kind}:${path}`;
	}

	claim(path: string | null, kind: EmptyPageTool): boolean {
		if (path === null) return false;
		const key = EmptyPageNoticeGate.key(path, kind);
		if (this.said.has(key)) return false;
		this.said.add(key);
		return true;
	}

	forget(path: string): void {
		this.said.delete(EmptyPageNoticeGate.key(path, "erase"));
		this.said.delete(EmptyPageNoticeGate.key(path, "select"));
	}

	forgetAll(): void {
		this.said.clear();
	}
}
