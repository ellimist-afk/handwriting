import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
		Notice: class {
			hide(): void {
			}
		},
	};
});

import HandwritingPlugin from "../main";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { claimMarkdown } from "./InlineClaim";

const NEW = "a1b2c3d4-0000-4000-8000-0000000000e3";
const OTHER = "a1b2c3d4-0000-4000-8000-0000000000e4";
const EOLS: [label: string, eol: string][] = [
	["LF", "\n"],
	["CRLF", "\r\n"],
];
const LINES = ["---", "title: A", "tags: [a, b]", "...", "---", "body text", ""];
const note = (eol: string): string => LINES.join(eol);
const withId = (eol: string): string => [...LINES.slice(0, 3), `handwriting-page-id: ${NEW}`, ...LINES.slice(3)].join(eol);
const OBSIDIAN_READS = { title: "A", tags: ["a", "b"] };

function frontmatterLines(text: string, eol: string): string[] {
	const lines = text.split(eol);
	const close = lines.indexOf("---", 1);
	return lines.slice(1, close);
}

function afterYamlEnd(fm: string[]): string[] {
	const end = fm.findIndex((l) => /^\.\.\.[ \t]*$/.test(l));
	return end < 0 ? [] : fm.slice(end + 1).filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));
}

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
		(err: unknown) => ({ err: String(err) })
	);
	return { result, after: notes.get(path)! };
}

describe("the first claim on a note whose frontmatter ends with a YAML end line", () => {
	for (const [label, eol] of EOLS) {
		it(`claimMarkdown writes the id above the end line and changes nothing else (${label})`, () => {
			const r = claimMarkdown(note(eol), NEW);
			console.log(`[claim-yaml-end ${label}] written frontmatter: ${JSON.stringify(frontmatterLines(r.content, eol))}`);
			expect(r.changed).toBe(true);
			expect(r.pageId).toBe(NEW);
			expect(r.content).toBe(withId(eol));
			expect(afterYamlEnd(frontmatterLines(r.content, eol))).toEqual([]);
			expect(parseMarkdownPage(r.content).pageId).toBe(NEW);
			const again = claimMarkdown(r.content, OTHER);
			expect(again.changed).toBe(false);
			expect(again.content).toBe(r.content);
			expect(again.pageId).toBe(NEW);
		});

		it(`the plugin's claim writes the id above the end line, in a block Obsidian still reads (${label})`, async () => {
			const { result, after } = await claimThroughPlugin(note(eol), OBSIDIAN_READS);
			console.log(`[claim-yaml-end plugin ${label}] result: ${JSON.stringify(result)} written frontmatter: ${JSON.stringify(frontmatterLines(after, eol))}`);
			expect(result).toMatchObject({ ok: { pageId: NEW, written: true } });
			expect(after).toBe(withId(eol));
			expect(afterYamlEnd(frontmatterLines(after, eol))).toEqual([]);
		});
	}
});
