import { isBoardInkId } from "../board/BoardId";
import { isSafePageId } from "../model/PageData";
import { isPdfInkId } from "../pdf/PdfIdentity";

export const SYNC_TOOL_COPY_NAMES: readonly { tool: string; pattern: RegExp }[] = [
	{ tool: "Syncthing", pattern: /^(.+)\.sync-conflict-\d{8}-\d{6}(?:-[A-Z0-9]{7})?\.json$/ },
	{ tool: "Dropbox", pattern: /^(.+) \([^()]+['’]s conflicted copy \d{4}-\d{2}-\d{2}(?: \(\d+\))?\)\.json$/ },
	{ tool: "iCloud", pattern: /^(.+) (?:[2-9]|[1-9]\d+)\.json$/ },
];

export function isSyncToolCopyName(name: string): boolean {
	return SYNC_TOOL_COPY_NAMES.some((n) => n.pattern.test(name));
}

export function syncToolCopyOf(name: string): string | null {
	for (const n of SYNC_TOOL_COPY_NAMES) {
		const m = n.pattern.exec(name);
		if (m && isSafePageId(m[1])) return m[1];
	}
	return null;
}

function oneDriveHeads(stem: string): string[] {
	if (stem.endsWith(".slides") || isBoardInkId(stem) || isPdfInkId(stem)) return [];
	const heads: string[] = [];
	for (let i = stem.indexOf("-"); i > 0; i = stem.indexOf("-", i + 1)) {
		const suffix = stem.slice(i + 1);
		if (suffix !== "" && !/^\d+$/.test(suffix) && isSafePageId(stem.slice(0, i))) heads.push(stem.slice(0, i));
	}
	return heads;
}

export function isPdfCopyId(id: string): boolean {
	return oneDriveHeads(id).some(isPdfInkId);
}

export function isOneDriveCopyNameOf(name: string, pageId: string): boolean {
	return name.endsWith(".json") && !isSyncToolCopyName(name) && oneDriveHeads(name.slice(0, -".json".length)).includes(pageId);
}

export interface OneDriveLook {
	names: ReadonlySet<string>;
	read(name: string): Promise<string | null>;
	noteOwns(id: string): boolean;
}

export function isBoardCopyName(name: string): boolean {
	if (!name.endsWith(".json")) return false;
	return oneDriveHeads(name.slice(0, -".json".length)).some((h) => isBoardInkId(h.toLowerCase()));
}

export async function oneDriveCopyOf(name: string, look: OneDriveLook): Promise<string | null> {
	if (!name.endsWith(".json") || isSyncToolCopyName(name) || isBoardCopyName(name)) return null;
	const stem = name.slice(0, -".json".length);
	if (!isSafePageId(stem)) return null;
	const heads = oneDriveHeads(stem).filter((h) => look.names.has(`${h}.json`));
	if (heads.length === 0 || look.noteOwns(stem)) return null;
	const text = await look.read(name);
	if (text === null) return null;
	let field: unknown;
	try {
		field = (JSON.parse(text.replace(/^\uFEFF/, "")) as { pageId?: unknown } | null)?.pageId;
	} catch {
		return null;
	}
	return typeof field === "string" && heads.includes(field) ? field : null;
}
