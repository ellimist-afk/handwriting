import { Notice, editorInfoField, type PaneType } from "obsidian";
import { isOpaqueAttachment } from "./InkAttachments";
import type { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LINK_STRINGS } from "./LassoLink";

const LINK = /(!?)(?:\[\[([^\]|\\]+)[^\]]*\]\]|\[(?:[^[\]]|\[[^[\]]*\])*\]\((?:<([^<>\n]*)>|((?:[^\s()]|\([^\s()]*\))+))(?:\s[^)\n]*)?\))/g;

const decoded = (path: string): string => {
	try {
		return decodeURIComponent(path);
	} catch {
		return path;
	}
};

export function lastNoteLink(text: string): string | null {
	let last: string | null = null;
	for (const [, embed, wiki, angled, bare] of text.matchAll(LINK)) {
		const link = wiki ?? decoded(angled ?? bare ?? "");
		if (!embed && !/^[a-z][a-z0-9+.-]*:/i.test(link)) last = link.trim() || last;
	}
	return last;
}

export function noteLinkOf(o: InkOverlayPlugin, id: string): string | null {
	const path = o.filePath(), a = path ? inlineInk.attachments(path).find((x) => x.id === id) : undefined;
	if (!a || isOpaqueAttachment(a)) return null;
	const { kind, from, to } = a.target, doc = o.view.state.doc;
	return lastNoteLink(doc.sliceString(from, to)) ?? (kind === "paragraph" ? lastNoteLink(doc.lineAt(Math.min(from, doc.length)).text) : null);
}

export function openNoteLink(o: InkOverlayPlugin, id: string, newLeaf: PaneType | boolean = false): boolean {
	const link = noteLinkOf(o, id), path = o.filePath(), app = o.view.state.field(editorInfoField, false)?.app;
	if (!link || !path || !app) return false;
	if (app.metadataCache.getFirstLinkpathDest(link.split("#")[0]!, path)) void app.workspace.openLinkText(link, path, newLeaf);
	else new Notice(LINK_STRINGS.noteGone);
	return true;
}
