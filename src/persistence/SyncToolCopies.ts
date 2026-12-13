import { isSafePageId } from "../model/PageData";
import { isPdfInkId } from "../pdf/PdfIdentity";

/**
 * The names three sync tools give the copy they keep when two devices changed
 * the same ink file before either saw the other's change. One list, shared by
 * the fork scan (each copy is listed as a kept copy against its live page) and
 * the live-page filter (a copy is never a page of its own), so the two can
 * never disagree about which files these are.
 *
 * For `<id>.json`:
 * - Syncthing: `<id>.sync-conflict-<yyyymmdd>-<hhmmss>-<first 7 of device id>.json`,
 *   and with no device part from releases that wrote none
 * - Dropbox: `<id> (<who>'s conflicted copy <yyyy-mm-dd>).json`, with ` (<n>)`
 *   after the date when that name was taken
 * - iCloud: `<id> <n>.json`, n from 2
 *
 * A page id holds no space, bracket or quote, so the Dropbox and iCloud names
 * can never be a live page; the Syncthing name can, which is why the filter
 * leaves out every name holding `.sync-conflict-`, as Syncthing itself tests.
 */
export const SYNC_TOOL_COPY_NAMES: readonly { tool: string; pattern: RegExp }[] = [
	{ tool: "Syncthing", pattern: /^(.+)\.sync-conflict-\d{8}-\d{6}(?:-[A-Z0-9]{7})?\.json$/ },
	{ tool: "Dropbox", pattern: /^(.+) \([^()]+['’]s conflicted copy \d{4}-\d{2}-\d{2}(?: \(\d+\))?\)\.json$/ },
	{ tool: "iCloud", pattern: /^(.+) (?:[2-9]|[1-9]\d+)\.json$/ },
];

/** Is this file name a sync tool's copy of an ink file? */
export function isSyncToolCopyName(name: string): boolean {
	return SYNC_TOOL_COPY_NAMES.some((n) => n.pattern.test(name));
}

/** The page id a sync tool's copy was made from, or null when the name is not one or the id is not a page id. */
export function syncToolCopyOf(name: string): string | null {
	for (const n of SYNC_TOOL_COPY_NAMES) {
		const m = n.pattern.exec(name);
		if (m && isSafePageId(m[1])) return m[1];
	}
	return null;
}

/**
 * OneDrive keeps its copy as `<id>-<computer name>.json`, a name a page of its
 * own can also have. The live pages a name could be such a copy of: each
 * prefix before a hyphen whose suffix is not all digits (`<id>-2` is a page of
 * its own). An id the plugin mints is never a copy: `pdf-<hex>`,
 * `pdf-<hex>-<n>`, and any id ending `.slides`.
 */
function oneDriveHeads(stem: string): string[] {
	if (stem.endsWith(".slides") || isPdfInkId(stem)) return [];
	const heads: string[] = [];
	for (let i = stem.indexOf("-"); i > 0; i = stem.indexOf("-", i + 1)) {
		const suffix = stem.slice(i + 1);
		if (suffix !== "" && !/^\d+$/.test(suffix) && isSafePageId(stem.slice(0, i))) heads.push(stem.slice(0, i));
	}
	return heads;
}

/**
 * Is this id a OneDrive copy of a PDF's page, by its shape alone? A PDF owns
 * only the ids it mints, so `pdf-<hex>-<suffix not all digits>` is never one
 * of its pages, whether or not the page it copies is still there.
 */
export function isPdfCopyId(id: string): boolean {
	return oneDriveHeads(id).some(isPdfInkId);
}

/** Is this name, by its shape, a OneDrive copy of `pageId`? For a copy `oneDriveCopyOf` already found. */
export function isOneDriveCopyNameOf(name: string, pageId: string): boolean {
	return name.endsWith(".json") && !isSyncToolCopyName(name) && oneDriveHeads(name.slice(0, -".json".length)).includes(pageId);
}

/** What `oneDriveCopyOf` looks at: the folder's names, a file's text by name, and whether a note owns an id. */
export interface OneDriveLook {
	names: ReadonlySet<string>;
	read(name: string): Promise<string | null>;
	noteOwns(id: string): boolean;
}

/**
 * The live page a OneDrive copy was made from, or null. A copy is a file named
 * a live page's id plus a suffix, with that page's file beside it, owned by no
 * note, whose own pageId field names that page. A PDF's own page is decided by
 * shape alone (see `oneDriveHeads`), never by the paths the file claims: a
 * copy carries the original's.
 */
export async function oneDriveCopyOf(name: string, look: OneDriveLook): Promise<string | null> {
	if (!name.endsWith(".json") || isSyncToolCopyName(name)) return null;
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
