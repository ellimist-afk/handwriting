import { describe, expect, it } from "vitest";
import { claimMarkdown, reassignMarkdown } from "../inline/InlineClaim";
import { FM_PAGE_ID, FM_VERSION, MD_VERSION, composeMarkdownPage, parseMarkdownPage, updateFrontmatter } from "./MarkdownPage";
import { BODY_BOX_ID, PageDocument } from "./PageDocument";

// Our keys in a frontmatter block that ends with a YAML end line (`...`), through every caller that writes them.
const ID = "a1b2c3d4-0000-4000-8000-0000000022a1";
const OTHER = "a1b2c3d4-0000-4000-8000-0000000022a2";
const EOLS: [label: string, eol: string][] = [
	["LF", "\n"],
	["CRLF", "\r\n"],
];
const note = (eol: string, fm: string[], body = "body text"): string => ["---", ...fm, "---", body, ""].join(eol);

function fmLines(text: string): string[] {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	return lines.slice(1, lines.indexOf("---", 1));
}

/** Content lines after the block's first column-0 `...` line: a second YAML document, which Obsidian cannot read. */
function afterYamlEnd(fm: string[]): string[] {
	const end = fm.findIndex((l) => /^\.\.\.(?:[ \t]|$)/.test(l));
	return end < 0 ? [] : fm.slice(end + 1).filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));
}

const idLine = (pad: string, id = ID): string => `${pad}${FM_PAGE_ID}: ${id}`;
const versionLine = (pad: string): string => `${pad}${FM_VERSION}: ${MD_VERSION}`;
const insertAt = (fm: string[], at: number, add: string[]): string[] => [...fm.slice(0, at), ...add, ...fm.slice(at)];

// Blocks that end with a `...` line; `at` is the index of that line, where our keys go.
const ENDED: [label: string, fm: string[], pad: string, at: number][] = [
	["end line last", ["title: A", "tags: [a, b]", "..."], "", 2],
	["end line with a comment", ["title: A", "... # end"], "", 1],
	["end line with trailing spaces", ["title: A", "...  "], "", 1],
	["blank and comment lines after the end line", ["title: A", "...", "", "# note"], "", 1],
	["list value before the end line", ["tags:", "  - a", "  - b", "..."], "", 3],
	["block scalar before the end line", ["desc: |", "  line one", "  line two", "..."], "", 3],
	["indented block", ["  title: A", "  tags: [a, b]", "..."], "  ", 2],
	["indented block, comment first", ["# note", "    title: A", "..."], "    ", 2],
];

// Blocks with no column-0 `...` line: our keys still go last, as before.
const NOT_ENDED: [label: string, fm: string[], pad: string][] = [
	["empty", [], ""],
	["one key", ["title: A"], ""],
	["indented", ["  title: A"], "  "],
	["dots in a block scalar", ["desc: |", "  ...", "  more"], ""],
	["dots inside a value", ["title: ...", "tags: [a]"], ""],
	["four dots in a folded scalar", ["desc: >", "  ....", "  x"], ""],
	["dots in a comment", ["title: A", "# ..."], ""],
	["indented, dots in a block scalar", ["  desc: |", "    ...", "  tags: [a]"], "  "],
];

describe("updateFrontmatter on a block that ends with a `...` line", () => {
	for (const [label, fm, pad, at] of ENDED) {
		for (const version of [true, false]) {
			it(`our keys go just above the end line (${label}, version=${version})`, () => {
				const add = version ? [versionLine(pad), idLine(pad)] : [idLine(pad)];
				const out = updateFrontmatter(fm, ID, { version });
				expect(out).toEqual(insertAt(fm, at, add));
				expect(afterYamlEnd(out)).toEqual([]);
			});
		}
	}

	it("an id line already above the end line is replaced in place; only the missing version goes above the end line", () => {
		const fm = ["title: A", idLine("", OTHER), "..."];
		expect(updateFrontmatter(fm, ID)).toEqual(["title: A", idLine(""), versionLine(""), "..."]);
	});
});

describe("updateFrontmatter on a block with no `...` line is written as before", () => {
	for (const [label, fm, pad] of NOT_ENDED) {
		for (const version of [true, false]) {
			it(`our keys go last (${label}, version=${version})`, () => {
				const add = version ? [versionLine(pad), idLine(pad)] : [idLine(pad)];
				expect(updateFrontmatter(fm, ID, { version })).toEqual([...fm, ...add]);
			});
		}
	}

	it("an id line is replaced in place and nothing is added", () => {
		const fm = ["title: A", idLine("", OTHER), "tags: [a]"];
		expect(updateFrontmatter(fm, ID, { version: false })).toEqual(["title: A", idLine(""), "tags: [a]"]);
	});
});

describe("every writer of our keys keeps them above a `...` line", () => {
	for (const [label, eol] of EOLS) {
		for (const [shape, fm, pad, at] of ENDED) {
			it(`claimMarkdown writes one id line above the end line, nothing else changed, read back, second claim no change (${shape}, ${label})`, () => {
				const r = claimMarkdown(note(eol, fm), ID);
				expect(r.changed).toBe(true);
				expect(r.content).toBe(note(eol, insertAt(fm, at, [idLine(pad)])));
				expect(afterYamlEnd(fmLines(r.content))).toEqual([]);
				expect(parseMarkdownPage(r.content).pageId).toBe(ID);
				const again = claimMarkdown(r.content, OTHER);
				expect(again.changed).toBe(false);
				expect(again.content).toBe(r.content);
				expect(again.pageId).toBe(ID);
			});
		}

		for (const [shape, fm, pad] of NOT_ENDED.filter(([, f]) => f.length > 0)) {
			it(`claimMarkdown on a block with no end line adds the id line last, as before (${shape}, ${label})`, () => {
				const r = claimMarkdown(note(eol, fm), ID);
				expect(r.content).toBe(note(eol, [...fm, idLine(pad)]));
			});
		}

		it(`reassignMarkdown swaps the id above the end line and changes nothing else (${label})`, () => {
			const fm = ["title: A", idLine(""), "..."];
			const r = reassignMarkdown(note(eol, fm), OTHER);
			expect(r.changed).toBe(true);
			expect(r.content).toBe(note(eol, ["title: A", idLine("", OTHER), "..."]));
			expect(parseMarkdownPage(r.content).pageId).toBe(OTHER);
		});

		it(`reassignMarkdown in an indented block ending with a \`...\` line keeps the id above it (${label})`, () => {
			const r = reassignMarkdown(note(eol, ["  title: A", idLine(""), "..."]), OTHER);
			expect(r.changed).toBe(true);
			expect(r.content).toBe(note(eol, ["  title: A", idLine("  ", OTHER), "..."]));
			expect(afterYamlEnd(fmLines(r.content))).toEqual([]);
			expect(parseMarkdownPage(r.content).pageId).toBe(OTHER);
		});

		it(`PageDocument: the first claim on a note whose block ends with \`...\` writes the id above it (${label})`, () => {
			const fm = ["title: A", "tags: [a, b]", "..."];
			const doc = new PageDocument();
			const parsed = doc.loadMarkdown(note(eol, fm));
			doc.applySidecar(undefined, parsed.blocks, parsed.images, 320);
			doc.claimIdentity();
			const outMd = doc.compose();
			expect(outMd).toBe(note(eol, insertAt(fm, 2, [idLine("", doc.pageId)])));
			expect(afterYamlEnd(fmLines(outMd))).toEqual([]);
			expect(parseMarkdownPage(outMd).pageId).toBe(doc.pageId);
		});

		it(`PageDocument: the first claim on an indented block ending with \`...\` writes the id at the indent above it (${label})`, () => {
			const fm = ["  title: A", "  tags: [a, b]", "..."];
			const doc = new PageDocument();
			const parsed = doc.loadMarkdown(note(eol, fm));
			doc.applySidecar(undefined, parsed.blocks, parsed.images, 320);
			doc.claimIdentity();
			const outMd = doc.compose();
			expect(outMd).toBe(note(eol, insertAt(fm, 2, [idLine("  ", doc.pageId)])));
			expect(parseMarkdownPage(outMd).pageId).toBe(doc.pageId);
		});

		it(`PageDocument: a body edit on a note with its id above \`...\` keeps the block as it was (${label})`, () => {
			const fm = ["title: A", idLine(""), "..."];
			const doc = new PageDocument();
			const parsed = doc.loadMarkdown(note(eol, fm));
			doc.applySidecar(undefined, parsed.blocks, parsed.images, 320);
			expect(doc.pageId).toBe(ID);
			doc.setText(BODY_BOX_ID, "new body");
			const outMd = doc.compose();
			expect(fmLines(outMd)).toEqual(fm);
			expect(parseMarkdownPage(outMd).pageId).toBe(ID);
		});
	}

	it("composeMarkdownPage writes version and id above the end line, with no id yet", () => {
		const out = fmLines(composeMarkdownPage({ pageId: ID, frontmatter: ["title: A", "..."], blocks: [] }));
		expect(out).toEqual(["title: A", versionLine(""), idLine(""), "..."]);
		expect(afterYamlEnd(out)).toEqual([]);
	});

	it("composeMarkdownPage on an indented block ending with `...` writes our keys at the indent above it", () => {
		const out = fmLines(composeMarkdownPage({ pageId: ID, frontmatter: ["  title: A", "..."], blocks: [{ id: "b1", text: "hi" }] }));
		expect(out).toEqual(["  title: A", versionLine("  "), idLine("  "), "..."]);
	});

	it("composeMarkdownPage with both keys above the end line changes nothing", () => {
		const fm = ["title: A", versionLine(""), idLine(""), "..."];
		const md = composeMarkdownPage({ pageId: ID, frontmatter: fm, blocks: [{ id: "b1", text: "hi" }] });
		expect(fmLines(md)).toEqual(fm);
		expect(parseMarkdownPage(md).pageId).toBe(ID);
	});
});
