import { printNote } from "./EmbedInkPrint";
import { anchorSizer, columnInset, printAnchor, sizerHeaderHeight } from "./EmbedInk";

export function embedInkRoot(sectionEl: HTMLElement): HTMLElement | null {
	return (
		sectionEl.closest<HTMLElement>(".markdown-embed-content") ??
		sectionEl.closest<HTMLElement>(".markdown-preview-view") ??
		sectionEl.closest<HTMLElement>(".markdown-preview-sizer") ??
		sectionEl.closest<HTMLElement>(".markdown-rendered")
	);
}

export function embedInkIsLiveEditorBlock(
	sectionEl: HTMLElement,
	containerEl: HTMLElement | null | undefined
): boolean {
	const start = sectionEl.isConnected ? sectionEl : (containerEl ?? sectionEl);
	for (let node: HTMLElement | null = start; node; node = node.parentElement) {
		if (node.classList?.contains("markdown-embed-content")) return false;
		if (
			node.classList?.contains("cm-editor") ||
			node.classList?.contains("markdown-source-view") ||
			node.classList?.contains("cm-embed-block")
		) return true;
	}
	return false;
}

let cardPart: ((el: HTMLElement) => string | null) | null = null;

export function initEmbedInkCards(read: typeof cardPart): void {
	cardPart = read;
}

export function embedInkPart(sectionEl: HTMLElement, containerEl: HTMLElement | null | undefined): string | null {
	const start = sectionEl.isConnected ? sectionEl : (containerEl ?? sectionEl);
	for (let node: HTMLElement | null = start; node; node = node.parentElement) {
		if (node.classList?.contains("inline-title")) return "#";
		if (!node.classList?.contains("markdown-embed") && !node.classList?.contains("internal-embed")) continue;
		const src = node.getAttribute?.("src");
		if (src !== null && src !== undefined) return src.includes("#") ? src.slice(src.indexOf("#")) : "";
	}
	try {
		return start.closest?.(".canvas-node-content") != null ? (cardPart?.(start) ?? null) : null;
	} catch {
		return null;
	}
}

export function embedInkIsSectionEmbed(
	sectionEl: HTMLElement,
	containerEl: HTMLElement | null | undefined
): boolean {
	return embedInkPart(sectionEl, containerEl)?.includes("#") === true;
}

export function embedInkInPopover(
	sectionEl: HTMLElement,
	containerEl: HTMLElement | null | undefined
): boolean {
	const start = sectionEl.isConnected ? sectionEl : (containerEl ?? sectionEl);
	return start.closest?.(".hover-popover") != null;
}

export function embedInkRootHidden(root: HTMLElement): boolean {
	for (let node: HTMLElement | null = root; node; node = node.parentElement) {
		if (node.style?.display === "none") return true;
	}
	return false;
}

export function embedInkRootFor(
	sectionEl: HTMLElement,
	containerEl: HTMLElement | null | undefined
): HTMLElement | null {
	return embedInkResolveRoot(sectionEl, containerEl).root;
}

export type EmbedInkVia = "section" | "container" | "observer" | "timer" | "none" | "print";

export function embedInkResolveRoot(
	sectionEl: HTMLElement,
	containerEl: HTMLElement | null | undefined
): { root: HTMLElement | null; via: "section" | "container" | "none" } {
	const fromSection = embedInkRoot(sectionEl);
	if (fromSection) return { root: fromSection, via: "section" };
	const fromContainer = containerEl ? embedInkRoot(containerEl) : null;
	if (fromContainer) return { root: fromContainer, via: "container" };
	return { root: null, via: "none" };
}

export const EMBED_INK_WAIT_MS = 10_000;

export function embedInkKeepWaiting(elapsedMs: number): boolean {
	return elapsedMs < EMBED_INK_WAIT_MS;
}

export function embedInkRetryDelay(elapsedMs: number): number {
	if (elapsedMs < 250) return 16;
	if (elapsedMs < 1_000) return 50;
	return 250;
}

export function embedInkDiagLine(via: EmbedInkVia, path: string, waitedMs: number): string {
	if (via === "print") return `[handwriting] export fit ${printNote}: ${path}`;
	return `[handwriting] embed ink root via ${via} after ${waitedMs}ms: ${path}`;
}

export function embedInkIsCollapsed(rect: { width: number; height: number } | null): boolean {
	if (!rect) return false;
	return rect.width <= 0 || rect.height <= 0;
}

export function embedInkRootIsEmbed(root: { classList: { contains(cls: string): boolean } }): boolean {
	return root.classList.contains("markdown-embed-content");
}

export function embedInkAnchor(root: HTMLElement, remeasure = false): { left: number; top: number } | null {
	const sizer = anchorSizer(root);
	if (!sizer) {
		if (embedInkRootIsEmbed(root)) {
			const inset = columnInset(root, null, root, remeasure);
			if (inset !== null) return { left: inset, top: 0 };
		}
		return printAnchor(root, remeasure);
	}
	if (sizer.offsetParent !== root) return null;
	return {
		left: sizer.offsetLeft + (columnInset(root, sizer, sizer, remeasure) ?? 0),
		top: sizer.offsetTop + sizerHeaderHeight(sizer),
	};
}
