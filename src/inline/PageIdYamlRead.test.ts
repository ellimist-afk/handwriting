import { describe, expect, it } from "vitest";
import { pageIdYamlReads, parseMarkdownPage } from "../model/MarkdownPage";
import { reassignMarkdown } from "./InlineClaim";

const KEY = "handwriting-page-id";
const ID = "a1b2c3d4-0000-4000-8000-0000000000c1";
const NEW = "a1b2c3d4-0000-4000-8000-0000000000d9";
const EOLS: [label: string, eol: string][] = [
	["LF", "\n"],
	["CRLF", "\r\n"],
];
const note = (eol: string, lines: string[]): string => ["---", ...lines, "---", "body text", ""].join(eol);
const AROUND = (own: string[]): string[] => ["title: A", ...own, "# kept", "tags:", "  - a"];

const READ: [label: string, lines: string[], after: string[]][] = [
	["a tag", [`${KEY}: !!str ${ID}`], [`${KEY}: ${NEW}`]],
	["an anchor before a comment", [`${KEY}: &a ${ID}   # kept`], [`${KEY}: ${NEW}   # kept`]],
	["an alias to the property above", [`title: &a ${ID}`, `${KEY}: *a`], [`title: &a ${ID}`, `${KEY}: ${NEW}`]],
	["folded block text", AROUND([`${KEY}: >-`, `  ${ID}`]), AROUND([`${KEY}: ${NEW}`])],
	["literal block text behind a comment", AROUND([`${KEY}: |-   # kept short`, `  ${ID}`]), AROUND([`${KEY}: ${NEW}`])],
	["a value that starts on the next line", AROUND([`${KEY}:`, `  ${ID}`]), AROUND([`${KEY}: ${NEW}`])],
	["a quoted value on the next line", AROUND([`${KEY}:`, "", `  "${ID}"`]), AROUND([`${KEY}: ${NEW}`])],
	["a quote carried over the line end by a backslash", AROUND([`${KEY}: "${ID.slice(0, 8)}\\`, `  ${ID.slice(8)}"`]), AROUND([`${KEY}: ${NEW}`])],
	["a bare ! tag", [`${KEY}: ! ${ID}`], [`${KEY}: ${NEW}`]],
	["an anchor then a tag", [`${KEY}: &a !!str ${ID}`], [`${KEY}: ${NEW}`]],
	["a tag then an anchor", [`${KEY}: !!str &a ${ID}`], [`${KEY}: ${NEW}`]],
	["a tag before a quoted value and a comment", [`${KEY}: !!str "${ID}"  # c`], [`${KEY}: ${NEW}  # c`]],
	["an anchor before a single-quoted value", [`${KEY}: &a '${ID}'`], [`${KEY}: ${NEW}`]],
	["a tag on the key line, the id below it", [`${KEY}: !!str`, `  ${ID}`, "title: A"], [`${KEY}: ${NEW}`, "title: A"]],
	["a comment on the key line, a comment line, then a tag and the id", [`${KEY}:   # where`, "  # why", `  !!str ${ID}  # c`], [`${KEY}: ${NEW}`]],
	["a tag before block text", [`${KEY}: !!str |-`, `  ${ID}`], [`${KEY}: ${NEW}`]],
	["a single-quoted value on the next line", [`${KEY}:`, `    '${ID}'  # c`], [`${KEY}: ${NEW}`]],
	["block text with blank lines after it", [`${KEY}: >-`, `    ${ID}`, "", "  ", "title: A"], [`${KEY}: ${NEW}`, "", "  ", "title: A"]],
	["block text with a comment at the left edge after it", [`${KEY}: |-`, `  ${ID}`, "# x", "title: A"], [`${KEY}: ${NEW}`, "# x", "title: A"]],
	["a tag with a deeper comment line after it", [`${KEY}: !!str ${ID}`, "  # x", "title: A"], [`${KEY}: ${NEW}`, "  # x", "title: A"]],
	["an alias to a quoted value, comments on both", [`title: &a "${ID}"   # c`, "tags: [x, y]", `${KEY}: *a   # c`], [`title: &a "${ID}"   # c`, "tags: [x, y]", `${KEY}: ${NEW}   # c`]],
	[
		"an alias to a tagged value below block text",
		["desc: |", "  some text", "  # more", `title: &a !!str ${ID}`, `${KEY}: *a`],
		["desc: |", "  some text", "  # more", `title: &a !!str ${ID}`, `${KEY}: ${NEW}`],
	],
];

const LEFT: [label: string, lines: string[]][] = [
	["an anchor a later line names", [`${KEY}: &a ${ID}`, "title: *a"]],
	["an anchor an earlier comment names", ["# see *a", `${KEY}: &a ${ID}`]],
	["block text that keeps its line end", [`${KEY}: |`, `  ${ID}`]],
	["block text that keeps every line end", [`${KEY}: >+`, `  ${ID}`]],
	["block text of two lines", [`${KEY}: |-`, `  ${ID}`, "  more"]],
	["block text after a blank line", [`${KEY}: |-`, "", `  ${ID}`]],
	["block text with an indent digit", [`${KEY}: |2-`, `  ${ID}`]],
	["block text with a longer blank line after it", [`${KEY}: |-`, `  ${ID}`, "     ", "title: A"]],
	["block text with a deeper # line after it", [`${KEY}: |-`, `  ${ID}`, "  # x", "title: A"]],
	["block text with a shallower # line after it", [`${KEY}: |-`, `    ${ID}`, "  # x", "title: A"]],
	["a tag before block text with a deeper # line after it", [`${KEY}: !!str |-`, `  ${ID}`, "  # x", "title: A"]],
	["a quote left open with no backslash", [`${KEY}: "${ID.slice(0, 8)}`, `  ${ID.slice(8)}"`]],
	["a quote carried to a line at the left edge", [`${KEY}: "${ID.slice(0, 8)}\\`, `${ID.slice(8)}"`]],
	["a quote carried over a blank line", [`${KEY}: "${ID.slice(0, 8)}\\`, "", `  ${ID.slice(8)}"`]],
	["a quote with another escape", [`${KEY}: "${ID.slice(0, 8)}\\x2d${ID.slice(9)}"`]],
	["plain text wrapped onto the next line", [`${KEY}: ${ID.slice(0, 8)}`, `  ${ID.slice(8)}`]],
	["two lines below the key", [`${KEY}:`, `  ${ID.slice(0, 8)}`, `  ${ID.slice(8)}`]],
	["a list below the key", [`${KEY}:`, `  - ${ID}`]],
	["a list at the left edge", [`${KEY}:`, `- ${ID}`]],
	["a one-line list", [`${KEY}: [${ID}]`]],
	["a map below the key", [`${KEY}:`, `  ${ID}: x`]],
	["a key below the key", [`${KEY}:`, `  ${ID}:`]],
	["a number below the key", [`${KEY}:`, "  12345"]],
	["a signed number below the key", [`${KEY}:`, "  -1e5"]],
	["a number that starts with a dot, behind an anchor", [`${KEY}: &a .5`]],
	["a tilde below the key", [`${KEY}:`, "  ~"]],
	["block text, a comment at the left edge, then a deeper line", [`${KEY}: >-`, `    ${ID}`, "# c", " x", "title: A"]],
	["a tag before block text, a comment at the left edge, then a deeper line", [`${KEY}: ! >-`, `    ${ID}`, "# c", " x", "title: A"]],
	["a number behind an anchor", [`${KEY}: &a 12345`]],
	["a number behind a text tag", [`${KEY}: !!str 12345`]],
	["another tag", [`${KEY}: !mine ${ID}`]],
	["an integer tag", [`${KEY}: !!int 12345`]],
	["two anchors", [`${KEY}: &a &b ${ID}`]],
	["an anchor whose name holds other marks", [`${KEY}: &a:b ${ID}`]],
	["an anchor a later word starts with", [`${KEY}: &a ${ID}`, "title: see *a:b"]],
	["an alias whose name holds other marks", [`title: &a.b ${ID}`, `${KEY}: *a.b`]],
	["an alias whose anchor a longer word starts with too", [`title: &a ${ID}`, "other: &a.b x", `${KEY}: *a`]],
	["two tags", [`${KEY}: !!str ! ${ID}`]],
	["a tag before an alias", [`title: &a ${ID}`, `${KEY}: !!str *a`]],
	["an alias with no anchor", [`${KEY}: *a`]],
	["an alias whose anchor comes later", [`${KEY}: *a`, `title: &a ${ID}`]],
	["an alias whose anchor is set twice", [`title: &a ${ID}`, "other: &a x", `${KEY}: *a`]],
	["an alias to an anchor inside a one-line list", [`tags: [&a ${ID}, b]`, `${KEY}: *a`]],
	["an alias to an anchor on a list item", ["tags:", `  - &a ${ID}`, `${KEY}: *a`]],
	["an alias to an anchor inside a quote", [`title: "x`, `t: &a ${ID}`, `  y"`, `${KEY}: *a`]],
	["an alias to a number", ["n: &a 12345", `${KEY}: *a`]],
	["an alias to a list", ["n: &a [x]", `${KEY}: *a`]],
	["the key inside another value's quote", [`title: "x`, `${KEY}: !!str ${ID}`, `  y"`]],
	["the key twice", [`${KEY}: !!str ${ID}`, `"${KEY}": x`]],
	["a quoted key", [`"${KEY}": !!str ${ID}`]],
	["a space before the colon", [`${KEY} : !!str ${ID}`]],
	["an indented block", ["  title: A", `  ${KEY}: !!str ${ID}`]],
	["a line above that is no property", ["- x", `${KEY}: !!str ${ID}`]],
	["an end mark above", ["title: A", "...", `${KEY}: !!str ${ID}`]],
	["an end mark after the value", [`${KEY}: !!str ${ID}`, "..."]],
	["a line that is no property after the value", [`${KEY}: !!str ${ID}`, "stray"]],
	["a tab-led line after the value", [`${KEY}: !!str ${ID}`, "\tstray"]],
	["a tab before the id below the key", [`${KEY}:`, `\t${ID}`]],
	["spaces then a tab before the id below the key", [`${KEY}:`, `  \t${ID}`]],
	["an empty value", [`${KEY}:`, "title: A"]],
	["a nested key only", ["meta:", `  ${KEY}: !!str ${ID}`]],
];

describe("The read of a page ID held behind a tag, an anchor or an alias, as block text or on later lines", () => {
	for (const [eolLabel, eol] of EOLS) {
		for (const [label, lines, after] of READ) {
			it(`${label}, ${eolLabel}: reads the ID, and the ID write then leaves the one ID line`, () => {
				const text = note(eol, lines);
				expect(pageIdYamlReads(text)).toBe(ID);
				const written = reassignMarkdown(text, NEW);
				expect(written.changed, "the ID write refused a note the read settled").toBe(true);
				expect(written.content, "lines outside the property changed").toBe(note(eol, after));
				expect(parseMarkdownPage(written.content).pageId).toBe(NEW);
			});
		}

		for (const [label, lines] of LEFT) {
			it(`${label}, ${eolLabel}: reads nothing`, () => {
				expect(pageIdYamlReads(note(eol, lines))).toBeUndefined();
			});
		}

		it(`a plain or quoted value on the key line, ${eolLabel}: reads what the line read reads`, () => {
			for (const value of [ID, `${ID}   # kept`, `"${ID}"`, `'${ID}' # kept`]) {
				const text = note(eol, ["title: A", `${KEY}: ${value}`, "tags: [a, b]"]);
				expect(parseMarkdownPage(text).pageId).toBe(ID);
				expect(pageIdYamlReads(text)).toBe(ID);
			}
		});

		it(`a byte-order mark before the fence, ${eolLabel}: still reads the ID`, () => {
			expect(pageIdYamlReads(String.fromCharCode(0xfeff) + note(eol, [`${KEY}: !!str ${ID}`]))).toBe(ID);
		});

		it(`no properties block, or one that never closes, ${eolLabel}: reads nothing`, () => {
			expect(pageIdYamlReads(["body text", `${KEY}: !!str ${ID}`, ""].join(eol))).toBeUndefined();
			expect(pageIdYamlReads(["---", `${KEY}: !!str ${ID}`, "body text", ""].join(eol))).toBeUndefined();
		});
	}
});
