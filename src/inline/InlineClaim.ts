import { MD_VERSION, parseMarkdownPage, updateFrontmatter, writePageIdValue } from "../model/MarkdownPage";
import { isSafePageId } from "../model/PageData";

/**
 * The one Markdown write the inline model ever makes: stamping `handwriting-page-id`
 * into a note's frontmatter the first time it acquires spatial state.
 *
 * Pure text-in/text-out so it is testable byte-for-byte, and so the caller can
 * run it inside `vault.process` (Obsidian's atomic read-modify-write). Both
 * identity rules are enforced here and at the call site:
 *
 * - The reference must exist before the referent: the caller AWAITS this write
 *   before scheduling any sidecar keyed by the id.
 * - Absence of a page id is never evidence of anything except "not claimed
 *   yet". If the file turns out to already carry an id (another pane or
 *   another device claimed first), that id WINS and the content comes back
 *   unchanged. Two writers can race the claim and still converge on one id.
 *
 * Uses the single frontmatter parser (`parseMarkdownPage.rawBody`), so the
 * malformed-fence corpus from the v0.8.0 audit is handled by construction: an
 * unterminated leading `---` is body and gains a fresh fence above it, and a
 * well-formed file gains exactly one line.
 */
export interface ClaimResult {
	content: string;
	/** The id the note actually has now: ours, or the one that beat us. */
	pageId: string;
	changed: boolean;
	/** Set when the file declares a newer handwriting-version; the caller must not write. */
	futureVersion?: number;
}

/**
 * Give an already-claimed note a DIFFERENT id. This is the duplicate-resolution
 * write, and the only other Markdown mutation the inline model can make.
 * Used exclusively on the COPY in a duplicate pair; the original is never
 * touched. Same single-parser, byte-precise reconstruction as the claim:
 * exactly the id line changes.
 *
 * Fails closed in both directions: an UNCLAIMED note comes back unchanged
 * (reassigning must never turn into claiming, because copying an ordinary note
 * must not mutate it), and a newer handwriting-version is not written to.
 */
export function reassignMarkdown(content: string, newId: string): ClaimResult {
	const parsed = parseMarkdownPage(content);
	if (!parsed.pageId || parsed.pageId === newId) {
		return { content, pageId: parsed.pageId ?? newId, changed: false };
	}
	if (parsed.version !== undefined && parsed.version > MD_VERSION) {
		return { content, pageId: parsed.pageId, changed: false, futureVersion: parsed.version };
	}
	// A quoted or indented id key gets only its value swapped; one that cannot be swapped is left alone.
	const write = writePageIdValue(content, newId);
	if (typeof write === "object") return { content: write.swapped, pageId: newId, changed: true };
	if (write !== "plain") return { content, pageId: parsed.pageId, changed: false };
	const fm = updateFrontmatter(parsed.frontmatter, newId, { version: false });
	const body = parsed.rawBody;
	const eol = parsed.eol;
	// The closing fence already ends with `eol` - the body follows directly.
	// A body that itself starts with `eol` (the user's own blank line) keeps
	// it; nothing extra is manufactured on top.
	const next = `---${eol}${fm.join(eol)}${eol}---${eol}${body}`;
	return { content: next, pageId: newId, changed: true };
}

/**
 * The note has a frontmatter block that Obsidian could not parse (its metadata
 * cache reports no frontmatter for it). An id written into that block would be
 * invisible to every id read, which all go through the cache, so the claim is
 * refused instead and the strokes wait in memory.
 */
export class UnreadableFrontmatterError extends Error {
	constructor() {
		super("Handwriting: Obsidian cannot read this note's frontmatter");
	}
}

/** The note's id key is one Obsidian reads but the claim cannot change, so no id is written. */
export class IdKeyNotWritableError extends Error {
	/** The note's frontmatter block as it was when the claim was refused. */
	readonly frontmatter: string;
	/** True when only Obsidian's cache held the key: the note's text has no id key line. */
	readonly onlyCached: boolean;
	constructor(frontmatter: string, onlyCached = false) {
		super("Handwriting: the page id key in this note cannot be changed");
		this.frontmatter = frontmatter;
		this.onlyCached = onlyCached;
	}
}

/** True when the text opens with a `---` fenced block, readable or not. */
export function hasFrontmatterBlock(content: string): boolean {
	return /^---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$)/.test(content);
}

/** The note's leading `---` block as written, or "" when it has none; a fence line may end in spaces or tabs. */
export function frontmatterBlockText(content: string): string {
	return /^---[^\S\n]*\n(?:[\s\S]*?\n)?---[^\S\n]*(?:\n|$)/.exec(content.replace(/^\uFEFF/, ""))?.[0] ?? "";
}

/**
 * True when that block holds nothing but blank and comment lines. YAML reads
 * such a block as empty, so Obsidian's cache reports no frontmatter for it,
 * exactly as for one it cannot parse; but an id written into it is read like
 * any other. Refusing the claim there meant ink on the note never saved.
 */
export function hasEmptyFrontmatterBlock(content: string): boolean {
	if (!hasFrontmatterBlock(content)) return false;
	// The block ends at its first closing fence line.
	const rows = content.split(/\r?\n/);
	const close = rows.indexOf("---", 1);
	return close > 0 && rows.slice(1, close).every((line) => line.trim() === "" || line.trim().startsWith("#"));
}

export function claimMarkdown(content: string, pageId: string, obsidianHasKey = false): ClaimResult {
	// A byte-order mark is not text. Left in front of a new fence, it ended
	// up at the start of the body, where it hid the note's first line from
	// Markdown (a `# heading` was no longer a heading). A fence written here
	// is the file's first byte.
	const parsed = parseMarkdownPage(content.replace(/^\uFEFF/, ""));
	// An id no sidecar can be named after (a template placeholder, "my page")
	// is not a claim: adopting it damage-locked the record and nothing drawn
	// was ever saved. It is replaced below, like a missing one.
	if (parsed.pageId && isSafePageId(parsed.pageId)) {
		// Someone already claimed it. Adopt their id, touch nothing.
		return { content, pageId: parsed.pageId, changed: false };
	}
	if (parsed.version !== undefined && parsed.version > MD_VERSION) {
		return { content, pageId, changed: false, futureVersion: parsed.version };
	}
	// An id key that cannot be swapped, or one only Obsidian reads, refuses: Obsidian reads this block.
	const write = writePageIdValue(content, pageId);
	if (write === "cannot" || (write === "none" && obsidianHasKey)) throw new IdKeyNotWritableError(frontmatterBlockText(content), write === "none");
	if (typeof write === "object") return { content: write.swapped, pageId, changed: true };
	// `handwriting-version` describes block markers, which the inline model never
	// writes, so the claim is the id line and nothing else.
	const fm = updateFrontmatter(parsed.frontmatter, pageId, { version: false });
	const body = parsed.rawBody;
	// Reassemble with the note's OWN line ending (parsed.eol), not a
	// hardcoded "\n" - a CRLF note used to come back with every line ending
	// rewritten to LF for the sake of one added frontmatter line
	// (audit-fixes-design.md 5i I5).
	const eol = parsed.eol;
	// The closing fence already ends with `eol` - the body follows directly.
	// A body that itself starts with `eol` (the user's own blank line) keeps
	// it; nothing extra is manufactured on top (regression: this used to add
	// a second `eol` here, which Obsidian's Live Preview hides properties, so
	// the user saw the extra blank line as an empty first row above their
	// text on the very first stroke on a fresh note).
	const next = `---${eol}${fm.join(eol)}${eol}---${eol}${body}`;
	return { content: next, pageId, changed: true };
}
