import type { EditorState, Line } from "@codemirror/state";
import { tl } from "../i18n/tl";
import { tableAround } from "./InkAttachments";
import { spaceProtectedBlocks, type SpaceProtectedBlock } from "./InsertSpace";

export function canLinkSelection(selection: { attach: boolean; groupIds: readonly string[] }): boolean {
	return selection.attach && selection.groupIds.length <= 1;
}

export const LINK_STRINGS = {
	protectedLine: tl("Handwriting: a link can't go on this line (a heading, table, code, math, comment or front matter)"),
	embedLine: tl("Handwriting: a link can't go on a line that is only an embed"),
	noLine: tl("Handwriting: no line of text under the ink to link from"),
	noRoom: tl("Handwriting: the link would wrap the line and move the ink below it; make room first"),
	gone: tl("Handwriting: the selected ink changed while the picker was open; nothing linked"),
	cantAttach: tl("Handwriting: the ink could not be attached to the link; nothing linked"),
	targetGone: tl("Handwriting: the linked note is gone; pick a note to link again"),
	noteGone: tl("Handwriting: the linked note is gone"),
	linked: (name: string) => tl("Linked to {name}. Tap the link icon to open it.", { name }),
} as const;

export const LINK_RENAME_CAP = 500;

export function linkInsertPoint(text: string): { at: number; sep: string } {
	let at = text.length;
	const block = /\s\^[A-Za-z0-9-]+\s*$/.exec(text);
	if (block) at = block.index;
	while (at > 0 && /\s/.test(text[at - 1]!)) at--;
	return { at, sep: at > 0 ? " " : "" };
}

export function linkColumns(text: string): number {
	let n = 0;
	for (const ch of text) n += isWide(ch.codePointAt(0)!) || PICTOGRAPHIC.test(ch) ? 2 : 1;
	return n;
}

export function linkWidthPx(text: string, measure: ((s: string) => number) | null, charWidth: number, scale: number): number {
	const w = measure ? measure(text) * scale : NaN;
	return Number.isFinite(w) && w > 0 ? w : linkColumns(text) * charWidth;
}

const PICTOGRAPHIC = /^\p{Extended_Pictographic}$/u;

const WIDE: readonly (readonly [number, number])[] = [
	[0x1100, 0x115f], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60],
	[0xffe0, 0xffe6], [0x20000, 0x3fffd],
];

const isWide = (cp: number) => WIDE.some(([lo, hi]) => cp >= lo && cp <= hi);

export function lineLinkRefusal(state: EditorState, line: Line): string | null {
	const doc = state.doc, n = line.number;
	const excluded = spaceProtectedBlocks((i) => doc.line(i).text, n)
		.filter((b) => b.frontmatter || isFence(doc.line(b.from).text));
	if (excluded.some((b) => b.from <= n && n <= b.to)) return LINK_STRINGS.protectedLine;
	const text = line.text, bare = text.trim();
	if (/^ {0,3}#{1,6}(\s|$)/.test(text)) return LINK_STRINGS.protectedLine;
	if (bare.startsWith("|") || (text.includes("|") && tableAround(doc.toString(), line.from))) return LINK_STRINGS.protectedLine;
	if (inPairedBlock(doc, n, excluded, "$$") || inPairedBlock(doc, n, excluded, "%%")) return LINK_STRINGS.protectedLine;
	if (isUnderline(text) && n > 1 && isParagraphText(doc.line(n - 1).text)) return LINK_STRINGS.protectedLine;
	if (THEMATIC_BREAK.test(text)) return LINK_STRINGS.protectedLine;
	if (isParagraphText(text)) {
		for (let i = n + 1; i <= doc.lines; i++) {
			const below = doc.line(i).text;
			if (isUnderline(below)) return LINK_STRINGS.protectedLine;
			if (!isParagraphText(below)) break;
		}
	}
	if (/^(!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\))$/.test(bare)) return LINK_STRINGS.embedLine;
	return null;
}

const isFence = (text: string) => /^ {0,3}(`{3,}|~{3,})/.test(text);

const THEMATIC_BREAK = /^ {0,3}([-*_])[ \t]*(?:\1[ \t]*){2,}$/;

const isUnderline = (text: string) => /^ {0,3}(?:=+|-+)[ \t]*$/.test(text);

function isParagraphText(text: string): boolean {
	if (text.trim() === "" || isFence(text) || THEMATIC_BREAK.test(text)) return false;
	if (/^ {0,3}#{1,6}(\s|$)/.test(text) || text.trim().startsWith("|")) return false;
	return !/^ {0,3}([-*+]|\d{1,9}[.)])(\s|$)/.test(text) && !/^ {0,3}>/.test(text);
}

function inPairedBlock(doc: EditorState["doc"], n: number, excluded: readonly SpaceProtectedBlock[], mark: string): boolean {
	let open = false, next = 0;
	for (let i = 1; i <= n; i++) {
		const block = excluded[next];
		if (block?.from === i) {
			i = block.to;
			next++;
			continue;
		}
		const bare = doc.line(i).text.trim();
		if (bare === mark) {
			if (i === n) return true;
			open = !open;
			continue;
		}
		if (i === n) return open || (bare.length > 2 * mark.length && bare.startsWith(mark) && bare.endsWith(mark));
	}
	return false;
}

export function resolveLinkTarget(path: string, exists: (path: string) => boolean, ledger: readonly (readonly [string, string])[]): string | null {
	if (exists(path)) return path;
	const seen = new Set([path]);
	let cur = path, found: string | null = null;
	for (let hop = 0; hop < LINK_RENAME_CAP; hop++) {
		let next: string | null = null;
		for (let i = ledger.length - 1; i >= 0; i--) {
			if (ledger[i]![0] === cur) {
				next = ledger[i]![1];
				break;
			}
		}
		if (next === null || seen.has(next)) break;
		seen.add(next);
		cur = next;
		if (exists(cur)) found = cur;
	}
	return found;
}

export function recordLinkRename(ledger: readonly (readonly [string, string])[], from: string, to: string, cap = LINK_RENAME_CAP): [string, string][] {
	return [...ledger.map(([a, b]) => [a, b] as [string, string]), [from, to] as [string, string]].slice(-cap);
}
