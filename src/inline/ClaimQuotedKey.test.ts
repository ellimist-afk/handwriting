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
import { claimMarkdown, IdKeyNotWritableError } from "./InlineClaim";

// The page id claim on a note whose id key is quoted or indented: the id already there wins, and a second id line is never added.
const ID = "a1b2c3d4-0000-4000-8000-0000000000c1";
const NEW = "a1b2c3d4-0000-4000-8000-0000000000d9";
const EOLS: [label: string, eol: string][] = [
	["LF", "\n"],
	["CRLF", "\r\n"],
];
const block = (eol: string, lines: string[]): string => ["---", ...lines, "---", "body text", ""].join(eol);
// Obsidian's YAML reads each of these as the top-level page id key.
const FORMS: [label: string, line: (value: string) => string[]][] = [
	["double-quoted key", (v) => ["title: A", `"handwriting-page-id": ${v}`, "tags: [a, b]"]],
	["single-quoted key", (v) => ["title: A", `'handwriting-page-id': ${v}`, "tags: [a, b]"]],
	["indented key", (v) => [`  handwriting-page-id: ${v}`]],
	["indented block", (v) => ["  title: A", `  handwriting-page-id: ${v}`, "  tags: [a, b]"]],
	["space before the colon", (v) => ["title: A", `handwriting-page-id : ${v}`]],
];
const UNSAFE: [label: string, value: string, swapped: string][] = [
	["a quoted unusable id", `"my page"`, `"${NEW}"`],
	["a plain unusable id", "my page", NEW],
];
// Any line Obsidian could read as the top-level id key, in the forms above.
const ID_LINE = /^[ \t]*(?:"handwriting-page-id"|'handwriting-page-id'|handwriting-page-id)[ \t]*:/gm;
const idLines = (text: string): number => (text.match(ID_LINE) ?? []).length;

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

describe("the page id claim on a note whose id key is quoted or indented", () => {
	for (const [form, line] of FORMS) {
		for (const [eolLabel, eol] of EOLS) {
			it(`${form}, ${eolLabel}: a usable id already there is adopted and the note is not written`, () => {
				const text = block(eol, line(ID));
				const r = claimMarkdown(text, NEW);
				expect(r.pageId, "the claim did not adopt the id the note carries").toBe(ID);
				expect(r.changed, "the claim wrote the note").toBe(false);
				expect(r.content).toBe(text);
			});

			for (const [what, value, swapped] of UNSAFE) {
				it(`${form}, ${what}, ${eolLabel}: the value is swapped in place, never a second id line`, () => {
					const text = block(eol, line(value));
					const r = claimMarkdown(text, NEW);
					expect(idLines(r.content), `id lines after the claim:\n${r.content}`).toBe(1);
					expect(r.changed).toBe(true);
					expect(r.pageId).toBe(NEW);
					expect(r.content, "bytes other than the id value changed").toBe(block(eol, line(swapped)));
				});
			}
		}
	}
});

describe("the claim on a note with a newer handwriting-version in a quoted or indented key", () => {
	const NEWER: [label: string, lines: string[]][] = [
		["quoted version, no id", ["title: A", `"handwriting-version": 99`]],
		["quoted version, quoted unusable id", [`'handwriting-version': 99`, `"handwriting-page-id": "my page"`]],
		["indented version and unusable id", ["  handwriting-version: 99", "  handwriting-page-id: my page"]],
	];
	for (const [form, lines] of NEWER) {
		for (const [eolLabel, eol] of EOLS) {
			it(`${form}, ${eolLabel}: nothing is written and the version is named`, () => {
				const text = block(eol, lines);
				const r = claimMarkdown(text, NEW);
				expect(r.changed, "the claim wrote a newer-format note").toBe(false);
				expect(r.futureVersion, "the newer version was not read").toBe(99);
				expect(r.content).toBe(text);
			});
		}
	}
});

describe("a claim that cannot swap the id Obsidian reads refuses and writes nothing", () => {
	const CANNOT: [label: string, lines: string[], obsidianReads: Record<string, unknown>][] = [
		["escaped key", [`"handwriting\\x2dpage-id": my page`], { "handwriting-page-id": "my page" }],
		["value in a flow list", [`"handwriting-page-id": [my page]`], { "handwriting-page-id": ["my page"] }],
	];
	for (const [form, lines, reads] of CANNOT) {
		for (const [eolLabel, eol] of EOLS) {
			it(`${form}, ${eolLabel}: the claim refuses and the note is byte-same`, async () => {
				const text = block(eol, lines);
				const { result, after } = await claimThroughPlugin(text, reads);
				expect(after, `the note was written:\n${after}`).toBe(text);
				expect("err" in result && result.err instanceof IdKeyNotWritableError, "the claim did not refuse").toBe(true);
			});
		}
	}
});

describe("controls: the claim as it is today", () => {
	for (const [eolLabel, eol] of EOLS) {
		it(`no frontmatter, ${eolLabel}: one id block is added above the body`, () => {
			const text = ["body text", ""].join(eol);
			const r = claimMarkdown(text, NEW);
			expect(r.changed).toBe(true);
			expect(r.content).toBe(block(eol, [`handwriting-page-id: ${NEW}`]));
		});

		it(`frontmatter with no id, ${eolLabel}: one id line is added at the end of the block`, () => {
			const r = claimMarkdown(block(eol, ["title: A"]), NEW);
			expect(r.changed).toBe(true);
			expect(r.content).toBe(block(eol, ["title: A", `handwriting-page-id: ${NEW}`]));
		});

		it(`frontmatter with no id, through the plugin, ${eolLabel}: one id line is added`, async () => {
			const text = block(eol, ["title: A"]);
			const { result, after } = await claimThroughPlugin(text, { title: "A" });
			expect("ok" in result && result.ok.pageId).toBe(NEW);
			expect(after).toBe(block(eol, ["title: A", `handwriting-page-id: ${NEW}`]));
		});

		it(`plain key, usable id, ${eolLabel}: adopted, the note is not written`, () => {
			const text = block(eol, ["title: A", `handwriting-page-id: ${ID}`]);
			const r = claimMarkdown(text, NEW);
			expect(r.pageId).toBe(ID);
			expect(r.changed).toBe(false);
			expect(r.content).toBe(text);
		});

		it(`plain key, unusable id, ${eolLabel}: the line is replaced in place`, () => {
			const r = claimMarkdown(block(eol, ["title: A", "handwriting-page-id: my page", "tags: a"]), NEW);
			expect(r.changed).toBe(true);
			expect(r.content).toBe(block(eol, ["title: A", `handwriting-page-id: ${NEW}`, "tags: a"]));
		});

		it(`plain newer version, ${eolLabel}: nothing is written`, () => {
			const text = block(eol, ["handwriting-version: 99"]);
			const r = claimMarkdown(text, NEW);
			expect(r.changed).toBe(false);
			expect(r.futureVersion).toBe(99);
			expect(r.content).toBe(text);
		});

		it(`an id key nested under a parent, ${eolLabel}: not the note's id, so one top-level id line is added`, () => {
			const r = claimMarkdown(block(eol, ["meta:", `  handwriting-page-id: ${ID}`]), NEW);
			expect(r.changed).toBe(true);
			expect(r.pageId).toBe(NEW);
			expect(r.content).toBe(block(eol, ["meta:", `  handwriting-page-id: ${ID}`, `handwriting-page-id: ${NEW}`]));
		});
	}
});
