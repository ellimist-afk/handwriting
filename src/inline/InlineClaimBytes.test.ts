import { describe, expect, it } from "vitest";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { claimMarkdown, IdKeyNotWritableError, reassignMarkdown } from "./InlineClaim";

const utf8 = new TextEncoder();
const fresh = "p-new-123";
const previous = "p-old-234";
const key = "handwriting-page-id";
const added = `${key}: ${fresh}`;
const lf = "A\n\nB  \nC";
const crlf = "A\r\n\r\nB  \r\nC\r\n";
const mixed = "A\n\nB  \r\nC\n";
const mixedWindows = "A\r\n\r\nB  \nC\r\n";
const properties = "---\ntitle: tea  \n# keep me\n";
const old = `---\n${key}: ${previous}\n---\n`;

describe("Adding a page ID keeps the original note bytes", () => {
	const header = `---\n${added}\n---\n`;
	const windowsHeader = `---\r\n${added}\r\n---\r\n`;
	const withProperties = properties + added + "\n---\n";

	it.each([
		["LF without a final newline", lf, header + lf],
		["CRLF with a final newline", crlf, windowsHeader + crlf],
		["blank first line", "\n\n" + lf, header + "\n\n" + lf],
		["empty note", "", header],
		["mixed endings with LF first", mixed, header + mixed],
		["mixed endings with CRLF first", mixedWindows, windowsHeader + mixedWindows],
		["byte-order mark before text", "\uFEFF" + lf, "\uFEFF" + header + lf],
		["byte-order mark before properties", "\uFEFF" + properties + "---\n" + lf, "\uFEFF" + withProperties + lf],
		["property comments and spaces", properties + "---\n" + lf, withProperties + lf],
		["LF properties and a CRLF body", properties + "---\n" + crlf, withProperties + crlf],
		["one line without a line ending", "A", header + "A"],
		["properties ending at the closing fence", "---\ntitle: tea\n---", `---\ntitle: tea\n${added}\n---`],
		["a padded empty block", "--- \r\n---\t", `--- \r\n${added}\r\n---\t`],
		["the line before the YAML end marker", "---\r\nx: y\n... # end\r\n---\n", `---\r\nx: y\n${added}\n... # end\r\n---\n`],
		["a template value with a comment", `---\n${key}: {{page-name}}  # keep\n---`, `---\n${key}: ${fresh}  # keep\n---`],
		["a quoted unusable ID with a comment", `---\n${key}:  'my page' # keep\n---`, `---\n${key}:  '${fresh}' # keep\n---`],
	])("%s", (_name, before, expected) => {
		const result = claimMarkdown(before, fresh);
		expect(result.changed).toBe(true);
		expect(utf8.encode(result.content)).toEqual(utf8.encode(expected));
		expect(parseMarkdownPage(result.content).pageId).toBe(fresh);
		expect(claimMarkdown(result.content, previous)).toEqual({ ...result, changed: false });
	});

	it("leaves an already claimed note alone", () => {
		const content = old + mixed;
		expect(claimMarkdown(content, fresh)).toEqual({ content, pageId: previous, changed: false });
	});

	it("refuses a list in a quoted ID property without changing the note", () => {
		const before = `---\r\n"${key}": [my page]\n---\r\n${mixed}`;
		let saved = before;
		expect(() => {
			saved = claimMarkdown(saved, fresh, true).content;
		}).toThrow(IdKeyNotWritableError);
		expect(utf8.encode(saved)).toEqual(utf8.encode(before));
	});
});

describe("A duplicate note keeps everything except its ID value", () => {
	it.each([
		["plain ID", old + lf],
		["plain ID with mixed endings", old + mixed],
		["plain ID followed by a comment", old.replace(previous, previous + "  # user comment") + lf],
		["quoted key with mixed endings", `---\n"${key}": "${previous}" # leave this\n---\n${mixed}`],
		["marked note with padded fences and a quoted value", `\uFEFF--- \r\n${key}:\t"${previous}"  \n---\t`],
	])("%s", (_name, before) => {
		const result = reassignMarkdown(before, fresh);
		expect(result.changed).toBe(true);
		expect(utf8.encode(result.content)).toEqual(utf8.encode(before.replace(previous, fresh)));
		expect(parseMarkdownPage(result.content).pageId).toBe(fresh);
	});

	it.each([
		["no ID", properties + "---\n" + mixed],
		["the requested ID", old.replace(previous, fresh) + mixed],
		["a newer format", old.replace("---\n", "---\nhandwriting-version: 99\n") + mixed],
	])("leaves a note with %s untouched", (_name, content) => {
		expect(reassignMarkdown(content, fresh)).toMatchObject({ content, changed: false });
	});
});

describe("A plain ID key takes a new ID whatever its one-line value starts with", () => {
	const note = (value: string, rest: string, title = "title: tea"): string =>
		`---\r\n${title}\n${key}: ${value}${rest}\r\n# keep me\n---\r\n${mixed}`;
	it.each([
		["[", "[my page]", ""],
		["[ with a comment", "[my page]", "  # keep"],
		["[ holding a quoted #", `["a #b", 'c''s']`, " # keep"],
		["]", "]x", ""],
		["{", "{a: b}", ""],
		["{ in a template with a format", "{{date:YYYY-MM-DD}}", "  # keep"],
		["}", "}x", ""],
		[",", ",x", ""],
		["&", "&a my page", ""],
		["*", "*a", ""],
		["!", "!!str my page", ""],
		["! before a quoted #", `!x "a #b"`, " # keep"],
		["|", "|", ""],
		["| with a comment", "|-", "  # keep"],
		[">", ">-", ""],
		["%", "%x", ""],
		["@", "@x", ""],
		["`", "`x`", ""],
		["- and a space", "- x", ""],
		["? and a space", "? x", ""],
		[": and a space", ": x", ""],
		["- alone", "-", ""],
		["? alone", "?", ""],
		[": alone", ":", ""],
		["a quoted value with text after it", `"a" b`, " # keep"],
	])("%s", (_name, value, rest) => {
		const before = note(value, rest);
		const expected = note(fresh, rest);
		const claimed = claimMarkdown(before, fresh);
		expect(claimed.changed, "the claim refused").toBe(true);
		expect(utf8.encode(claimed.content), "claim").toEqual(utf8.encode(expected));
		expect(parseMarkdownPage(claimed.content).pageId).toBe(fresh);
		expect(claimMarkdown(claimed.content, previous)).toEqual({ ...claimed, changed: false });
		const reassigned = reassignMarkdown(before, fresh);
		expect(reassigned.changed, "the duplicate write refused").toBe(true);
		expect(utf8.encode(reassigned.content), "duplicate write").toEqual(utf8.encode(expected));
	});

	it("a plain key under an indented block keeps its place", () => {
		const before = note("[my page]", "", "  title: tea");
		const result = claimMarkdown(before, fresh);
		expect(utf8.encode(result.content)).toEqual(utf8.encode(note(fresh, "", "  title: tea")));
		expect(parseMarkdownPage(result.content).pageId).toBe(fresh);
	});

});

function readProperties(md: string): Record<string, string | string[]> | null {
	const rows = md.replace(/^\uFEFF/, "").split(/\r?\n/);
	if (rows[0]?.trimEnd() !== "---") return null;
	const out: Record<string, string | string[]> = {};
	let list: string[] | null = null;
	for (const row of rows.slice(1)) {
		if (row.trimEnd() === "---") return out;
		if (row.trim() === "" || row.trim().startsWith("#")) continue;
		const item = /^ +- (\S+)$/.exec(row);
		const property = /^([\w-]+):(?: +([\w-]+(?: [\w-]+)*))? *(?: #.*)?$/.exec(row);
		if (item && list) {
			list.push(item[1]!);
		} else if (property) {
			list = property[2] === undefined ? [] : null;
			out[property[1]!] = property[2] ?? list!;
		} else {
			return null;
		}
	}
	return null;
}

describe("A plain ID key whose value runs onto later lines becomes the one ID line", () => {
	const SHAPES: [name: string, lines: string[]][] = [
		["a list as the Properties editor writes it", [`${key}:`, "  - my page"]],
		["a list of two with a blank line and a comment inside", [`${key}:`, "  - my page", "", "  # between", "  - other"]],
		["a list written at the key's own indent", [`${key}:`, "- my page", "- other"]],
		["literal block text", [`${key}: |`, "  my page", "", "  second line"]],
		["folded block text after a comment", [`${key}: >-  # short`, "  my", "  page"]],
		["block text with lines that read as comments", [`${key}: |`, "  # Title", "  my page", "  # end"]],
		["block text that is one line reading as a comment", [`${key}: |`, "  # only"]],
		["a list left open", [`${key}: [a,`, "  b]"]],
		["a list left open that goes on at the key's indent", [`${key}: [a,`, "b]"]],
		["a list left open before a comment", [`${key}: [a, # b`, "  c]  # done"]],
		["a list left open over quoted brackets", [`${key}: ["a]",`, "  'b] # c', d]"]],
		["a map left open", [`${key}: {a: b,`, "  c: d}"]],
		["a quote left open", [`${key}: "a`, '  b"']],
		["a quote left open that goes on at the key's indent", [`${key}: 'it''s`, "mine'"]],
		["a quote left open over a line that reads like a property", [`${key}: "a`, 'other: b"']],
		["plain text wrapped onto the next line", [`${key}: my page`, "  and more"]],
		["a value that starts on the next line", [`${key}:`, "  my page"]],
		["a map nested under the key", [`${key}:`, "  a: b", "  c:", "    - d"]],
	];
	const ENDINGS: [name: string, eol: string, keyEol: string][] = [
		["LF", "\n", "\n"],
		["CRLF", "\r\n", "\r\n"],
		["a CRLF key line among LF lines", "\n", "\r\n"],
		["an LF key line among CRLF lines", "\r\n", "\n"],
	];
	const page = (property: string[], eol: string, keyEol: string): string =>
		`---${eol}title: tea  ${eol}` +
		property.map((line, i) => line + (i === 0 ? keyEol : eol)).join("") +
		`# keep me${eol}tags:${eol}  - a${eol}---${eol}${mixed}`;

	for (const [shape, lines] of SHAPES) {
		for (const [ending, eol, keyEol] of ENDINGS) {
			const before = page(lines, eol, keyEol);
			const expected = page([added], eol, keyEol);

			it(`${shape}, ${ending}: the first ID replaces that property's lines and nothing else`, () => {
				const claimed = claimMarkdown(before, fresh, true);
				expect(claimed.changed).toBe(true);
				expect(utf8.encode(claimed.content)).toEqual(utf8.encode(expected));
				expect(parseMarkdownPage(claimed.content).pageId).toBe(fresh);
				expect(readProperties(claimed.content), "the properties as a YAML read sees them").toEqual({ title: "tea", [key]: fresh, tags: ["a"] });
				expect(claimMarkdown(claimed.content, previous)).toEqual({ ...claimed, changed: false });
			});

			it(`${shape}, ${ending}: a duplicate's new ID replaces that property's lines and nothing else`, () => {
				const reassigned = reassignMarkdown(before, fresh);
				expect(reassigned.changed).toBe(true);
				expect(reassigned.pageId).toBe(fresh);
				expect(utf8.encode(reassigned.content)).toEqual(utf8.encode(expected));
				expect(readProperties(reassigned.content), "the properties as a YAML read sees them").toEqual({ title: "tea", [key]: fresh, tags: ["a"] });
			});
		}
	}

	it.each([
		["a blank line and a comment after the value stay", `---\n${key}:\n  - my page\n\n  # a comment\ntitle: tea\n---\n`, `---\n${added}\n\n  # a comment\ntitle: tea\n---\n`],
		["the last property before a closing fence with no line ending", `---\ntitle: tea\n${key}:\n  - my page\n---`, `---\ntitle: tea\n${added}\n---`],
		["the only property, after a byte-order mark", `\uFEFF--- \r\n${key}: >\r\n  my page\r\n---\r\n${crlf}`, `\uFEFF--- \r\n${added}\r\n---\r\n${crlf}`],
		["a quote that never closes takes only its own line", `---\n${key}: "a\ntitle: tea\n---\n`, `---\n${added}\ntitle: tea\n---\n`],
		["a list that never closes takes only its own lines", `---\n${key}: [a,\n  b\ntitle: tea\n---\n`, `---\n${added}\ntitle: tea\n---\n`],
		["a quote that closes inside another property takes only its own line", `---\n${key}: 'a\ntitle: tea's\n---\n`, `---\n${added}\ntitle: tea's\n---\n`],
		["a list that closes before other text takes only its own line", `---\n${key}: [a,\ntitle] tea\n---\n`, `---\n${added}\ntitle] tea\n---\n`],
		["a colon inside a word opens no quote", `---\n${key}: [a:'b, c]  # keep\ntitle: it's]\n---\n`, `---\n${added}  # keep\ntitle: it's]\n---\n`],
		["a quoted key inside a map still holds its quoted value", `---\n${key}: {"a":"b # c",\n  d: e}\ntitle: tea\n---\n`, `---\n${added}\ntitle: tea\n---\n`],
		["a plain key under an indented block takes no line at the block's indent", `---\n  title: tea\n${key}:\n  tags: a\n---\n`, `---\n  title: tea\n${added}\n  tags: a\n---\n`],
	])("%s", (_name, before, expected) => {
		const claimed = claimMarkdown(before, fresh, true);
		expect(claimed.changed).toBe(true);
		expect(utf8.encode(claimed.content)).toEqual(utf8.encode(expected));
		expect(parseMarkdownPage(claimed.content).pageId).toBe(fresh);
	});

	it.each([
		["a space before the colon", `---\n${key} : [my page]\n---\n`],
		["a space before the colon and a list on later lines", `---\n${key} :\n  - my page\n---\n`],
		["a quoted key with a list on later lines", `---\n"${key}":\n  - my page\n---\n`],
		["an indented key with block text", `---\n  title: tea\n  ${key}: |\n    my page\n---\n`],
	])("%s is still refused and left as it was", (_name, before) => {
		let saved = before;
		expect(() => {
			saved = claimMarkdown(saved, fresh).content;
		}).toThrow(IdKeyNotWritableError);
		expect(saved).toBe(before);
		expect(reassignMarkdown(before, fresh)).toMatchObject({ content: before, changed: false });
	});

	it("an indented comment under a one-line value stays where it is, as before", () => {
		const before = `---\n${key}: my page  # keep\n  # a note\n\ntitle: tea\n---\n`;
		const expected = `---\n${added}  # keep\n  # a note\n\ntitle: tea\n---\n`;
		expect(claimMarkdown(before, fresh, true).content).toBe(expected);
		expect(reassignMarkdown(before, fresh).content).toBe(expected);
	});

	it("wrapped text whose first line is itself a usable ID keeps that ID and is not written, as before", () => {
		const before = `---\n${key}: my\n  page\n---\n`;
		expect(claimMarkdown(before, fresh, true)).toEqual({ content: before, pageId: "my", changed: false });
	});

	it.each([
		["an empty ID key", `---\n${key}:\ntitle: tea\n---\n`],
		["an empty ID key with comment and blank lines under it", `---\n${key}:\n  # none yet\n\n# note\ntitle: tea\n---\n`],
	])("a duplicate write leaves %s alone", (_name, before) => {
		expect(reassignMarkdown(before, fresh)).toMatchObject({ content: before, changed: false });
	});

	it("a newer format is not written when the value is on later lines", () => {
		const before = `---\nhandwriting-version: 99\n${key}:\n  - my page\n---\n`;
		expect(reassignMarkdown(before, fresh)).toMatchObject({ content: before, changed: false, futureVersion: 99 });
		expect(claimMarkdown(before, fresh, true)).toMatchObject({ content: before, changed: false, futureVersion: 99 });
	});
});
