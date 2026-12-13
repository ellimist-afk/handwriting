import { describe, expect, it } from "vitest";
import { claimMarkdown, reassignMarkdown } from "../inline/InlineClaim";
import { FM_PAGE_ID, FM_VERSION, MD_VERSION, composeMarkdownPage, parseMarkdownPage, updateFrontmatter } from "./MarkdownPage";
import { BODY_BOX_ID, PageDocument } from "./PageDocument";

// Our keys in a frontmatter block indented as a whole, through every caller that writes them.
const ID = "a1b2c3d4-0000-4000-8000-0000000000e1";
const OTHER = "a1b2c3d4-0000-4000-8000-0000000000e2";
const EOLS: [label: string, eol: string][] = [
	["LF", "\n"],
	["CRLF", "\r\n"],
];
const note = (eol: string, fm: string[], body = "body text"): string => ["---", ...fm, "---", body, ""].join(eol);

function fmLines(text: string): string[] {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	return lines.slice(1, lines.indexOf("---", 1));
}

/** Content lines that do not start at the block's indent: a YAML parse error after an indented first key. */
const offIndent = (fm: string[], pad: string): string[] =>
	fm.filter((l) => l.trim() !== "" && !l.trim().startsWith("#") && !l.startsWith(pad));
const idLines = (fm: string[]): string[] => fm.filter((l) => l.trim().replace(/^["']|["']?\s*:.*$/g, "") === FM_PAGE_ID);

/** updateFrontmatter as it stood before indented blocks kept their indent; blocks with no indent must match it byte for byte. */
function updateFrontmatterBefore(existing: string[], pageId: string, opts: { version?: boolean } = {}): string[] {
	const ours = new Map<string, string>();
	if (opts.version !== false) ours.set(FM_VERSION, String(MD_VERSION));
	ours.set(FM_PAGE_ID, pageId);
	const out: string[] = [];
	const seen = new Set<string>();
	for (const line of existing) {
		const key = line.slice(0, line.indexOf(":"));
		if (ours.has(key)) {
			if (seen.has(key)) continue;
			out.push(`${key}: ${ours.get(key)!}`);
			seen.add(key);
		} else {
			out.push(line);
		}
	}
	for (const [key, value] of ours) {
		if (!seen.has(key)) out.push(`${key}: ${value}`);
	}
	return out;
}

const NO_INDENT: string[][] = [
	[],
	["tags: [a, b]"],
	["title: A", "handwriting-page-id: old"],
	["handwriting-page-id: old", "title: A", "handwriting-page-id: dup"],
	['"handwriting-page-id": old'],
	["handwriting-page-id : old"],
	["parent:", "  handwriting-page-id: nested", "  child: x"],
	["# comment", "", "title: A"],
	["  # indented comment", "title: A"],
	["handwriting-version: 1", "handwriting-page-id: old", "handwriting: page"],
	["handwriting-page-idX"],
	["title: |", "  line one", "  line two"],
	["", "   ", "title: A"],
	["tags:", "  - a", "  - b", "handwriting-version: 7"],
];

describe("blocks with no indent are written as before", () => {
	for (const fm of NO_INDENT) {
		for (const version of [true, false]) {
			it(`${JSON.stringify(fm)} version=${version}`, () => {
				expect(updateFrontmatter(fm, ID, { version })).toEqual(updateFrontmatterBefore(fm, ID, { version }));
			});
		}
	}
});

describe("an indented block keeps our keys at its indent", () => {
	const SHAPES: [label: string, fm: string[], pad: string][] = [
		["two spaces", ["  title: A", "  tags: [a, b]"], "  "],
		["four spaces", ["    title: A"], "    "],
		["one space", [" title: A"], " "],
		["comment first", ["# note", "  title: A"], "  "],
		["block scalar last", ["  title: A", "  desc: |", "    line one", "    line two"], "  "],
		["list value last", ["  tags:", "    - a", "    - b"], "  "],
	];
	for (const [label, eol] of EOLS) {
		for (const [shape, fm, pad] of SHAPES) {
			it(`claimMarkdown writes one id line at the indent, read back, second claim no change (${shape}, ${label})`, () => {
				const r = claimMarkdown(note(eol, fm), ID);
				const out = fmLines(r.content);
				expect(r.changed).toBe(true);
				expect(offIndent(out, pad)).toEqual([]);
				expect(idLines(out)).toEqual([`${pad}${FM_PAGE_ID}: ${ID}`]);
				// Only the id line was added; the user's lines and line endings are as they were.
				expect(out.slice(0, fm.length)).toEqual(fm);
				expect(r.content.split(eol).length).toBe(note(eol, fm).split(eol).length + 1);
				expect(parseMarkdownPage(r.content).pageId).toBe(ID);
				const again = claimMarkdown(r.content, OTHER);
				expect(again.changed).toBe(false);
				expect(again.content).toBe(r.content);
				expect(again.pageId).toBe(ID);
			});
		}

		it(`reassignMarkdown moves a column-0 id line in an indented block to the indent (${label})`, () => {
			const r = reassignMarkdown(note(eol, ["  title: A", `${FM_PAGE_ID}: ${ID}`]), OTHER);
			const out = fmLines(r.content);
			expect(r.changed).toBe(true);
			expect(offIndent(out, "  ")).toEqual([]);
			expect(idLines(out)).toEqual([`  ${FM_PAGE_ID}: ${OTHER}`]);
			expect(parseMarkdownPage(r.content).pageId).toBe(OTHER);
		});

		it(`reassignMarkdown swaps an indented id value, one id line (${label})`, () => {
			const r = reassignMarkdown(note(eol, ["  title: A", `  ${FM_PAGE_ID}: ${ID}`]), OTHER);
			const out = fmLines(r.content);
			expect(idLines(out)).toEqual([`  ${FM_PAGE_ID}: ${OTHER}`]);
			expect(offIndent(out, "  ")).toEqual([]);
			expect(parseMarkdownPage(r.content).pageId).toBe(OTHER);
		});
	}

	it("composeMarkdownPage writes version and id at the indent, with no id yet", () => {
		const out = fmLines(composeMarkdownPage({ pageId: ID, frontmatter: ["  title: A"], blocks: [] }));
		expect(offIndent(out, "  ")).toEqual([]);
		expect(out).toEqual(["  title: A", `  ${FM_VERSION}: ${MD_VERSION}`, `  ${FM_PAGE_ID}: ${ID}`]);
	});

	it("composeMarkdownPage replaces an id line at the indent, never adds a second", () => {
		const fm = ["  title: A", `  ${FM_PAGE_ID}: ${ID}`, `  ${FM_VERSION}: ${MD_VERSION}`];
		const md = composeMarkdownPage({ pageId: ID, frontmatter: fm, blocks: [{ id: "b1", text: "hi" }] });
		const out = fmLines(md);
		expect(out).toEqual(fm);
		expect(parseMarkdownPage(md).pageId).toBe(ID);
	});

	it("composeMarkdownPage replaces a quoted id key at the indent, never adds a second", () => {
		const fm = ["  title: A", `  "${FM_PAGE_ID}": "${ID}"`];
		const out = fmLines(composeMarkdownPage({ pageId: ID, frontmatter: fm, blocks: [] }));
		expect(idLines(out)).toEqual([`  ${FM_PAGE_ID}: ${ID}`]);
		expect(offIndent(out, "  ")).toEqual([]);
	});

	for (const [label, eol] of EOLS) {
		it(`PageDocument: a body edit on a note with an indented id keeps one id line at the indent (${label})`, () => {
			const md = note(eol, ["  title: A", `  ${FM_PAGE_ID}: ${ID}`]);
			const doc = new PageDocument();
			const parsed = doc.loadMarkdown(md);
			doc.applySidecar(undefined, parsed.blocks, parsed.images, 320);
			expect(doc.pageId).toBe(ID);
			doc.setText(BODY_BOX_ID, "new body");
			const outMd = doc.compose();
			const out = fmLines(outMd);
			expect(out).toEqual(["  title: A", `  ${FM_PAGE_ID}: ${ID}`]);
			expect(outMd.split(eol)[0]).toBe("---");
			expect(parseMarkdownPage(outMd).pageId).toBe(ID);
		});

		it(`PageDocument: the first claim on an indented note writes the id at the indent (${label})`, () => {
			const md = note(eol, ["  title: A", "  tags: [a, b]"]);
			const doc = new PageDocument();
			const parsed = doc.loadMarkdown(md);
			doc.applySidecar(undefined, parsed.blocks, parsed.images, 320);
			doc.claimIdentity();
			const outMd = doc.compose();
			const out = fmLines(outMd);
			expect(offIndent(out, "  ")).toEqual([]);
			expect(idLines(out)).toEqual([`  ${FM_PAGE_ID}: ${doc.pageId}`]);
			expect(parseMarkdownPage(outMd).pageId).toBe(doc.pageId);
		});
	}
});
