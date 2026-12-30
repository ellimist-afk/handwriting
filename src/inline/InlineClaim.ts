import { MD_VERSION, parseMarkdownPage, writePageIdValue } from "../model/MarkdownPage";
import { isSafePageId } from "../model/PageData";
import { isBoardInkId } from "../board/BoardId";

export interface ClaimResult {
	content: string;
	pageId: string;
	changed: boolean;
	futureVersion?: number;
}

export function reassignMarkdown(content: string, newId: string): ClaimResult {
	const parsed = parseMarkdownPage(content);
	const write = writePageIdValue(content, newId);
	const onLaterLines = typeof write === "object" && write.ranOn === true;
	if ((!parsed.pageId && !onLaterLines) || parsed.pageId === newId) {
		return { content, pageId: parsed.pageId ?? newId, changed: false };
	}
	if (parsed.version !== undefined && parsed.version > MD_VERSION) {
		return { content, pageId: parsed.pageId ?? newId, changed: false, futureVersion: parsed.version };
	}
	if (typeof write !== "object") return { content, pageId: parsed.pageId ?? newId, changed: false };
	return { content: write.content, pageId: newId, changed: true };
}

export class UnreadableFrontmatterError extends Error {
	constructor() {
		super("Handwriting: Obsidian cannot read this note's frontmatter");
	}
}

export class IdKeyNotWritableError extends Error {
	readonly frontmatter: string;
	readonly onlyCached: boolean;
	constructor(frontmatter: string, onlyCached = false) {
		super("Handwriting: the page id key in this note cannot be changed");
		this.frontmatter = frontmatter;
		this.onlyCached = onlyCached;
	}
}

export function hasFrontmatterBlock(content: string): boolean {
	return /^---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$)/.test(content);
}

export function frontmatterBlockText(content: string): string {
	return /^---[^\S\n]*\n(?:[\s\S]*?\n)?---[^\S\n]*(?:\n|$)/.exec(content.replace(/^\uFEFF/, ""))?.[0] ?? "";
}

export function hasEmptyFrontmatterBlock(content: string): boolean {
	if (!hasFrontmatterBlock(content)) return false;
	const rows = content.split(/\r?\n/);
	const close = rows.indexOf("---", 1);
	return close > 0 && rows.slice(1, close).every((line) => line.trim() === "" || line.trim().startsWith("#"));
}

export function claimMarkdown(content: string, pageId: string, obsidianHasKey = false): ClaimResult {
	const parsed = parseMarkdownPage(content);
	if (parsed.pageId && isSafePageId(parsed.pageId) && !isBoardInkId(parsed.pageId.toLowerCase())) {
		return { content, pageId: parsed.pageId, changed: false };
	}
	if (parsed.version !== undefined && parsed.version > MD_VERSION) {
		return { content, pageId, changed: false, futureVersion: parsed.version };
	}
	const write = writePageIdValue(content, pageId, !obsidianHasKey);
	if (typeof write !== "object") throw new IdKeyNotWritableError(frontmatterBlockText(content), write === "none");
	return { content: write.content, pageId, changed: true };
}
