import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
		Notice: class {
			hide(): void {
				/* no-op */
			}
		},
	};
});

import HandwritingPlugin from "../main";
import { claimMarkdown } from "./InlineClaim";

// The first claim on a note whose whole frontmatter block is indented and has no id key.
const NEW = "a1b2c3d4-0000-4000-8000-0000000000d9";
const EOLS: [label: string, eol: string][] = [
	["LF", "\n"],
	["CRLF", "\r\n"],
];
const block = (eol: string, lines: string[]): string => ["---", ...lines, "---", "body text", ""].join(eol);
const INDENTED = ["  title: A", "  tags: [a, b]"];
// What Obsidian's YAML reads from INDENTED: the block is valid, so the claim is not refused as unreadable.
const OBSIDIAN_READS = { title: "A", tags: ["a", "b"] };

/** The frontmatter lines of a note, between its two fences. */
function frontmatterLines(text: string, eol: string): string[] {
	const lines = text.split(eol);
	const close = lines.indexOf("---", 1);
	return lines.slice(1, close);
}

/** claimNotePageId on one note, with Obsidian's read of its frontmatter given. */
async function claimThroughPlugin(text: string, obsidianReads: Record<string, unknown>) {
	const path = "c/note.md";
	const notes = new Map([[path, text]]);
	const file = { path, basename: "note" };
	const self = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		app: {
			vault: {
				getFileByPath: (p: string) => (notes.has(p) ? file : null),
				process: async (_f: unknown, fn: (data: string) => string) => {
					const next = fn(notes.get(path)!);
					notes.set(path, next);
					return next;
				},
			},
			metadataCache: { getFileCache: () => ({ frontmatter: obsidianReads }) },
		},
		pageIds: { register: () => ({ kind: "registered" }) },
		pageIdWatchReady: false,
		checkOwnClaimLater: vi.fn(),
		persistOwners: vi.fn(),
	});
	const claim = (HandwritingPlugin.prototype as unknown as {
		claimNotePageId: (path: string, proposed: string) => Promise<{ pageId: string; futureVersion?: number }>;
	}).claimNotePageId;
	const result = await claim.call(self, path, NEW).then(
		(r) => ({ ok: r }),
		(err: unknown) => ({ err })
	);
	return { result, after: notes.get(path)! };
}

describe("the first claim on a note whose whole frontmatter block is indented and has no id", () => {
	for (const [label, eol] of EOLS) {
		it(`claimMarkdown writes the id line at the block's own indent (${label})`, () => {
			const r = claimMarkdown(block(eol, INDENTED), NEW);
			console.log(`[claim-indented ${label}] written frontmatter: ${JSON.stringify(frontmatterLines(r.content, eol))}`);
			// Top-level keys of a YAML block mapping share one indent; a key at column 0 after "  title: A" is a parse error.
			expect(frontmatterLines(r.content, eol).filter((l) => l.trim() !== "" && !l.startsWith("  "))).toEqual([]);
			expect(frontmatterLines(r.content, eol)).toContain(`  handwriting-page-id: ${NEW}`);
		});

		it(`the plugin's claim leaves a block Obsidian still reads (${label})`, async () => {
			const { result, after } = await claimThroughPlugin(block(eol, INDENTED), OBSIDIAN_READS);
			console.log(`[claim-indented plugin ${label}] result: ${JSON.stringify(result)} written frontmatter: ${JSON.stringify(frontmatterLines(after, eol))}`);
			expect(result).toHaveProperty("ok");
			expect(frontmatterLines(after, eol).filter((l) => l.trim() !== "" && !l.startsWith("  "))).toEqual([]);
		});
	}
});
