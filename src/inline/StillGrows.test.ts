import { afterEach, describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { BlockType } from "@codemirror/view";
import { instances, type InkOverlayPlugin } from "./InkOverlay";
import { noteZoomed, stillGrows } from "./ReadRowsFirst";

const ROW = 15, PATH = "still-grows.md";
interface Block { from: number; to: number; height: number; type?: unknown }
interface Pane { blocks?: Block[]; caret?: number; unread?: number[]; zoom?: number; less?: number }

const added: InkOverlayPlugin[] = [];
afterEach(() => { for (const o of added.splice(0)) instances.delete(o); });
function pane(doc: Text, { blocks = [], caret = 1, unread = [], zoom = 1, less = 0 }: Pane): void {
	const at = doc.line(caret).to, view = {
		state: { doc, selection: { ranges: [{ from: at, to: at }] } }, contentDOM: { clientWidth: 700 }, defaultCharacterWidth: 5, defaultLineHeight: ROW, viewport: { from: 0, to: doc.line(doc.lines - less).to },
		lineBlockAt: (pos: number) => {
			const { from, to, number } = doc.lineAt(pos), block = blocks.find((b) => number >= b.from && number <= b.to);
			return block ? { from: doc.line(block.from).from, to: doc.line(block.to).to, height: block.height, type: block.type ?? BlockType.WidgetRange } : { from, to, height: ROW, type: BlockType.Text };
		},
	};
	const o = { container: {}, view, pinchScaleNow: zoom, filePath: () => PATH, lineAnchors: { guesses: (lines: readonly number[]) => lines.some((n) => unread.includes(n)) } } as unknown as InkOverlayPlugin;
	added.push(o);
	instances.add(o);
}
const WORDS = "Words.", CALLOUT = ["> [!note] Title", "> ![[pic.png]]"], TABLE = ["| a | b |", "| --- | --- |", "| 1 | 2 |"], LINK = "[docs](https://example.org/a/long/address)";

describe("a row put into the text", () => {
	it.each<[string, string[], Pane, boolean]>([
		["of words, read", [WORDS], {}, false],
		["of words, not read yet", [WORDS], { unread: [2] }, false],
		["of words that fill two rows, not read yet", [`${WORDS} `.repeat(40).trim()], { unread: [2] }, false],
		["of words, not read yet, the editor counts two rows for it", [WORDS], { unread: [2], blocks: [{ from: 2, to: 2, height: 2 * ROW, type: BlockType.Text }] }, false],
		["of words in capitals, not read yet", ["WORDS IN CAPITALS"], { unread: [2] }, false],
		["of words in wider letters, not read yet", ["\u6587\u5b57"], { unread: [2] }, false],
		["of words with signs that hide nothing, not read yet", ["\u201eA < b\u201c for $5 (50 %), c = d"], { unread: [2] }, false],
		["a row of a list, not read yet", ["- words"], { unread: [2] }, false],
		["a row of a list with numbers, set in, not read yet", ["\t1. words"], { unread: [2] }, false],
		["a task, not read yet", ["- [ ] words"], { unread: [2] }, false],
		["a link in a list, not read yet", [`- ${LINK}`], { unread: [2] }, false],
		["a quote in a list, not read yet", ["- > words"], { unread: [2] }, true],
		["of words with a mark in them, not read yet", ["See **this**"], { unread: [2] }, false],
		["of a file's name and a tag, not read yet", ["IMG_2034.png #one"], { unread: [2] }, false],
		["a link, not read yet", [LINK], { unread: [2] }, false],
		["a link by another name, not read yet", ["See [[Top|top]]"], { unread: [2] }, false],
		["a heading, not read yet", ["## Words"], { unread: [2] }, false],
		["a heading with the sign of a table in it, not read yet", ["## Words | more"], { unread: [2] }, false],
		["of spaces, not read yet", ["  "], { unread: [2] }, false],
		["of words with a comment in them, not read yet", ["Words %% not shown %%"], { unread: [2] }, false],
		["of words with a formula in them, not read yet", ["So $x^2$ is"], { unread: [2] }, true],
		["of words with a picture in them, not read yet", ["See ![[pic.png]]"], { unread: [2] }, true],
		["a row of a quote, not read yet", ["> words"], { unread: [2] }, true],
		["a line between rows, not read yet", ["---"], { unread: [2] }, false],
		["a line of stars between rows, not read yet", ["***"], { unread: [2] }, false],
		["a line between rows, drawn in the place of its row", ["---"], { blocks: [{ from: 2, to: 2, height: ROW }] }, false],
		["the same, not read yet, by the guess the app has for it", ["---"], { unread: [2], blocks: [{ from: 2, to: 2, height: 20 }] }, false],
		["a line of stars with spaces, not read yet, by that guess", ["* * *"], { unread: [2], blocks: [{ from: 2, to: 2, height: 20 }] }, false],
		["a line, not read yet, in a row with a block that hangs on it", ["---"], { unread: [2], blocks: [{ from: 2, to: 2, height: 60, type: [{ type: BlockType.WidgetRange }, { type: BlockType.WidgetAfter }] }] }, true],
		["a line in a quote, not read yet", ["> ---"], { unread: [2], blocks: [{ from: 2, to: 2, height: 20 }] }, true],
		["a line and the row under it in one block, not read yet", ["---", WORDS], { unread: [2, 3], blocks: [{ from: 2, to: 3, height: 40 }] }, true],
		["the same, drawn", ["---", WORDS], { blocks: [{ from: 2, to: 3, height: 40 }] }, true],
		["of words set in as code is, not read yet", ["    words"], { unread: [2] }, false],
		["a block of code, not read yet", ["```js", "a | b", "```"], { unread: [2, 3, 4] }, false],
		["a block of code that a plugin draws, not read yet", ["```mermaid", "a", "```"], { unread: [2, 3, 4] }, true],
		["a block of code in a quote, not read yet", ["> ```", "> words", "> ```"], { unread: [2, 3, 4] }, true],
		["of words in a closed fold, not read yet", [WORDS], { unread: [2], blocks: [{ from: 1, to: 2, height: ROW, type: BlockType.Text }] }, true],
		["a picture, as low as a row", ["![[pic.png]]"], { blocks: [{ from: 2, to: 2, height: ROW, type: BlockType.Text }] }, true],
		["a picture at its height", ["![[pic.png]]"], { blocks: [{ from: 2, to: 2, height: 150 }] }, false],
		["a picture at its height, the caret at its words over it", ["![[pic.png]]"], { caret: 2, blocks: [{ from: 2, to: 2, height: 150 + ROW }] }, true],
		["two pictures in a row, as high as the first", ["![[pic.png]] ![[other.png]]"], { blocks: [{ from: 2, to: 2, height: 150, type: BlockType.Text }] }, true],
		["a picture in a list, at its height", ["- ![[pic.png]]"], { blocks: [{ from: 2, to: 2, height: 150, type: BlockType.Text }] }, false],
		["a callout with a picture in it, drawn", CALLOUT, { blocks: [{ from: 2, to: 3, height: 90 }] }, true],
		["the same, asked for the picture's row alone", CALLOUT.slice(1), { blocks: [{ from: 1, to: 2, height: 90 }] }, true],
		["a callout of words, drawn", ["> [!note] Title", "> words"], { blocks: [{ from: 2, to: 3, height: 90 }] }, false],
		["a callout of words, the caret in it", ["> [!note] Title", "> words"], { caret: 2 }, true],
		["a note put in, its frame there", ["![[Other note]]"], { blocks: [{ from: 2, to: 2, height: 90 }] }, true],
		["a formula block, drawn", ["$$x^2$$"], { blocks: [{ from: 2, to: 2, height: 60 }] }, true],
		["a table, as its rows", TABLE, { caret: 4 }, true],
		["a table without outer marks, as its rows", ["a | b", "--- | ---"], {}, true],
		["words over ---, read: a heading by it", [WORDS, "---"], {}, false],
		["a table, drawn", TABLE, { blocks: [{ from: 2, to: 4, height: 90 }] }, false],
		["a table with a picture in a cell, drawn", [...TABLE, "| ![[pic.png]] | 4 |"], { blocks: [{ from: 2, to: 5, height: 90 }] }, true],
		["a link over two rows, the caret in it", [LINK], { caret: 2, blocks: [{ from: 2, to: 2, height: 2 * ROW, type: BlockType.Text }] }, true],
		["a link over two rows, the caret in it, the note's last row not drawn", [LINK], { caret: 2, less: 1, blocks: [{ from: 2, to: 2, height: 2 * ROW, type: BlockType.Text }] }, false],
		["a link over two rows, the caret elsewhere", [LINK], { caret: 1, blocks: [{ from: 2, to: 2, height: 2 * ROW, type: BlockType.Text }] }, false],
		["a link in one row, the caret in it", [LINK], { caret: 2 }, false],
		["bold words over two rows, the caret in them", ["**Words** and more"], { caret: 2, blocks: [{ from: 2, to: 2, height: 2 * ROW, type: BlockType.Text }] }, true],
		["words over two rows, the caret in them", [WORDS], { caret: 2, blocks: [{ from: 2, to: 2, height: 2 * ROW, type: BlockType.Text }] }, false],
	])("%s", (_name, rows, at, grows) => {
		const doc = Text.of(["Top.", ...rows, "", "Below."]);
		pane(doc, at);
		expect(stillGrows(PATH, doc, rows.map((_, i) => i + 2))).toBe(grows);
	});
	it("no row put in: none", () => {
		const doc = Text.of(["Top.", "Below."]);
		pane(doc, {});
		expect(stillGrows(PATH, doc, [])).toBe(false);
	});
	it.each<[string, string[], boolean]>([
		["under words", ["Top.", WORDS, "Below."], false],
		["under a heading", ["## Top", WORDS, "Below."], false],
		["under an empty row", ["", WORDS, "Below."], false],
		["the first of the note", [WORDS, "Below."], false],
		["over ---, a heading by it", ["Top.", WORDS, "---"], false],
		["over ===, a heading by it", ["Top.", WORDS, "  === "], false],
		["in a block of code", ["```", WORDS, "```"], false],
		["in a block of code that a plugin draws", ["```mermaid", "a", WORDS, "```"], true],
		["right under a block of code that a plugin draws", ["```mermaid", "a", "```", WORDS, "Below."], false],
		["in a block of code in a comment of HTML", ["<!--", "```", WORDS, "```", "-->"], true],
		["under a quote", ["> Top.", WORDS, "Below."], true],
		["under a row of a list", ["- Top.", WORDS, "Below."], false],
		["under words with marks in them", ["See **this**", WORDS, "Below."], false],
		["under a link by another name", ["[[Top|top]]", WORDS, "Below."], false],
		["over a quote", ["Top.", WORDS, "> Below."], false],
		["over HTML", ["Top.", WORDS, "<b>Below.</b>"], true],
		["under a row of a table", ["| 1 | 2 |", WORDS, "Below."], true],
		["under a table without outer marks", ["a | b", "--- | ---", "1 | 2", WORDS, "Below."], true],
		["under words under a table without outer marks", ["a | b", "--- | ---", "1 | 2", "More of it", WORDS, "Below."], true],
		["under words in a formula", ["$$", "a", WORDS, "$$"], true],
		["after words with signs of their own and an empty row", ["a < b for $5 | $6", "", "More", WORDS, "Below."], false],
		["under words that go on a quote", ["> Top.", "More of it", WORDS, "Below."], true],
		["after a quote and an empty row", ["> Top.", "", WORDS, "Below."], false],
		["over a table", ["Top.", WORDS, "| a | b |", "| --- | --- |"], true],
		["in a formula over several rows", ["$$", "a", "", WORDS, "b", "$$"], true],
		["in a comment over several rows", ["%%", "a", "", WORDS, "b", "%%"], false],
		["under the mark of a comment that nothing ends", ["%%", "a", "", WORDS, "Below."], false],
		["under the mark of a formula that nothing ends", ["This one is dear ($$).", "a", "", WORDS, "Below."], false],
		["right under the mark of a formula that nothing ends", ["This one is dear ($$).", WORDS, "Below."], false],
		["under the mark of a comment of HTML that nothing ends", ["a <!-- b", "", WORDS, "Below."], false],
		["in a formula, and further down the mark of one that nothing ends", ["$$", "a", WORDS, "$$", "", "This one is dear ($$).", "Below."], true],
		["in a comment of HTML over several rows", ["<!-- a", "", WORDS, "b -->"], true],
		["in a block of HTML", ["<div>", "a", WORDS, "</div>"], true],
		["in a formula after a block of code with the same mark", ["```sh", "echo $$", "```", "", "$$", "a", "", WORDS, "$$"], true],
		["in a formula after the same mark as code in a sentence", ["Use `$$` here.", "", "$$", "a", "", WORDS, "$$"], true],
		["in a block of HTML under a row like a heading", ["<div>", "# x", WORDS, "</div>"], true],
		["in HTML that goes on over empty rows", ["<pre>", "a", "", WORDS, "</pre>"], true],
		["after a block of code with the mark of a formula", ["```sh", "echo $$", "```", "", WORDS, "Below."], false],
		["after a block of HTML and an empty row", ["<div>", "a", "</div>", "", WORDS, "Below."], false],
		["in a block of code behind an empty row", ["```", "a", "", WORDS, "```"], false],
		["after a formula and an empty row", ["$$", "a", "$$", "", WORDS, "Below."], false],
		["right under a formula", ["$$", "a", "$$", WORDS, "Below."], false],
		["right under a block of code", ["```", "a", "```", WORDS, "Below."], false],
		["after HTML that went on over empty rows", ["<pre>", "a", "", "</pre>", WORDS, "Below."], false],
	])("a row of words not read yet, %s", (_name, rows, grows) => {
		const doc = Text.of(rows), n = rows.indexOf(WORDS) + 1;
		pane(doc, { caret: doc.lines, unread: [n] });
		expect(stillGrows(PATH, doc, [n])).toBe(grows);
	});
	it.each<[string, string[], boolean]>([
		["over a table", ["Top.", "## Words", "| a | b |", "| --- | --- |"], false],
		["over ---", ["Top.", "## Words", "---"], false],
		["under a quote", ["> Top.", "## Words", "Below."], false],
		["in a formula", ["$$", "## Words", "$$"], true],
	])("a heading not read yet, %s", (_name, rows, grows) => {
		const doc = Text.of(rows), n = rows.indexOf("## Words") + 1;
		pane(doc, { caret: doc.lines, unread: [n] });
		expect(stillGrows(PATH, doc, [n])).toBe(grows);
	});
	it("the page id put in at the top, the pane far down: the editor has its height where the properties are out of sight", () => {
		const id = ["---", "handwriting-page-id: 0a1b2c3d-0000-4000-8000-000000000003", "---"], doc = Text.of([...id, "Top."]), all = [1, 2, 3];
		pane(doc, { caret: 4, unread: all, blocks: [{ from: 1, to: 3, height: 0 }] });
		expect(stillGrows(PATH, doc, all), "out of sight").toBe(false);
		instances.delete(added.pop()!);
		pane(doc, { caret: 4, unread: all, blocks: [{ from: 1, to: 3, height: 90 }] });
		expect(stillGrows(PATH, doc, all), "a block of some height").toBe(true);
	});
	it.each<[string, string, number]>([
		["one row each", "handwriting-page-id: 0a1b2c3d-0000-4000-8000-000000000003", ROW],
		["a row with marks among them", "tags: [one, two]", ROW],
		["a row among them that needs two", `title: ${"words ".repeat(30)}`, 2 * ROW],
	])("the properties put in at the top, shown as text, never read, %s: they hold nothing back", (_name, row, height) => {
		const doc = Text.of(["---", row, "---", "Top."]);
		pane(doc, { caret: 4, unread: [1, 2, 3], blocks: [{ from: 2, to: 2, height, type: BlockType.Text }] });
		expect(stillGrows(PATH, doc, [1, 2, 3])).toBe(false);
	});
	it("a row between two others that begin with --- further down is none of the properties, nor is one of a quote under a --- that nothing shuts", () => {
		const doc = Text.of(["Top.", "---", "> words", "---", "Below."]), none = Text.of(["---", "> words"]);
		pane(doc, { caret: 5, unread: [3] });
		pane(none, { unread: [2] });
		expect([stillGrows(PATH, doc, [3]), stillGrows(PATH, none, [2])]).toEqual([true, true]);
	});
	it("two panes: a heading read in one of them is read, a picture has to stand in both", () => {
		const doc = Text.of(["Top.", "## Words", "![[pic.png]]", "Below."]);
		pane(doc, { blocks: [{ from: 3, to: 3, height: 150 }] });
		pane(doc, { unread: [2], blocks: [{ from: 3, to: 3, height: ROW, type: BlockType.Text }] });
		expect([stillGrows(PATH, doc, [2]), stillGrows(PATH, doc, [2, 3])]).toEqual([false, true]);
	});
	it("two panes: the note is zoomed while one of them is, and a pane on another note does not count", () => {
		const doc = Text.of(["Top."]);
		pane(doc, {});
		const before = noteZoomed(PATH);
		pane(doc, { zoom: 0.5 });
		expect([before, noteZoomed(PATH), noteZoomed("other.md")]).toEqual([false, true, false]);
	});
	it("no pane on the note any more: eleven rows of words hold nothing back, eleven of a quote do", () => {
		const rows = Array.from({ length: 11 }, (_, i) => i + 2), of = (row: string): boolean => stillGrows(PATH, Text.of(["", ...rows.map(() => row)]), rows);
		expect([of(WORDS), of("> words")]).toEqual([false, true]);
	});
	it("no pane on the note any more: a heading and words over --- hold nothing back", () => {
		const doc = Text.of(["## Words", WORDS, "---", "Below."]);
		expect([stillGrows(PATH, doc, [1]), stillGrows(PATH, doc, [2])]).toEqual([false, false]);
	});
	it("no pane on the note any more: the text tells, and more rows than a pane draws were not read", () => {
		const doc = Text.of([WORDS, "![[pic.png]]", ...TABLE, ...Array.from({ length: 12 }, () => WORDS), LINK]), rows = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 6);
		expect([[1], [2], [3], [18], rows(10), rows(11)].map((lines) => stillGrows(PATH, doc, lines))).toEqual([false, true, true, false, false, true]);
	});
});
