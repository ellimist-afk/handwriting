import { NodeType, Tree } from "@lezer/common";
import { describe, expect, it, vi } from "vitest";
import { inObsidiansOwnText } from "./BlockEmbedExtension";
import { BLOCK, look as lookAtNote, obsidianBlock, obsidianImageEmbed, obsidianInline } from "./blockEmbedDrawRig.test.util";

vi.mock("obsidian", async (importOriginal) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	return { ...(await importOriginal<object>()), editorInfoField: field({ file: { path: "note.md" } }), editorLivePreviewField: field(true) };
});

const types = new Map<string, NodeType>();
const top = NodeType.define({ id: 0, name: "Document", top: true });
function typeOf(classes: string): NodeType {
	const name = classes.split(" ").sort().join("_");
	let t = types.get(name);
	if (!t) {
		t = NodeType.define({ id: types.size + 1, name });
		types.set(name, t);
	}
	return t;
}

type Tok = [text: string, classes: string];
type Line = [classes: string, tokens: Tok[]];

function note(lines: { text: string; line: Line }[], parsedTo?: number): { doc: string; tree: Tree } {
	const doc = lines.map((l) => l.text).join("\n");
	const children: Tree[] = [];
	const positions: number[] = [];
	let lineFrom = 0;
	for (const { text, line } of lines) {
		const [lineClasses, toks] = line;
		const kids: Tree[] = [];
		const at: number[] = [];
		let cursor = 0;
		for (const [t, classes] of toks) {
			const i = text.indexOf(t, cursor);
			if (i < 0) throw new Error(`no "${t}" in "${text}"`);
			kids.push(new Tree(typeOf(classes), [], [], t.length));
			at.push(i);
			cursor = i + t.length;
		}
		if (lineClasses !== "") {
			children.push(new Tree(typeOf(lineClasses), kids, at, text.length));
			positions.push(lineFrom);
		} else {
			kids.forEach((k, j) => {
				children.push(k);
				positions.push(lineFrom + at[j]!);
			});
		}
		lineFrom += text.length + 1;
	}
	return { doc, tree: new Tree(top, children, positions, parsedTo ?? doc.length) };
}

const EMBED = `![[${BLOCK}]]`;
const embedTokens: Tok[] = [
	["![[", "formatting-link formatting-link-start formatting-embed"],
	[BLOCK, "hmd-internal-link"],
	["]]", "formatting-link formatting-link-end"],
];

function look(n: { doc: string; tree: Tree }, obsidian: ReturnType<typeof obsidianImageEmbed>[]): { held: string[]; drawn: string[] } {
	return lookAtNote({ doc: n.doc, tree: n.tree, obsidian });
}

const between = (doc: string, part: string): [number, number] => [doc.indexOf(part), doc.indexOf(part) + part.length];

describe("where a block is drawn in Live Preview, read from Obsidian's syntax tree", () => {
	it("a marked block embed in a code span: no block, the code stays text", () => {
		const n = note([{ text: `Use \`${EMBED}\` here.`, line: ["", [["`", "formatting formatting-code inline-code"], [EMBED, "inline-code"], ["`", "formatting formatting-code inline-code"]]] }]);
		expect(look(n, [])).toEqual({ held: [], drawn: [] });
	});

	it("a marked block embed in a fenced code block: no block, the code stays text", () => {
		const n = note([
			{ text: "```", line: ["HyperMD-codeblock HyperMD-codeblock-begin HyperMD-codeblock-begin-bg HyperMD-codeblock-bg", [["```", "formatting formatting-code-block"]]] },
			{ text: EMBED, line: ["HyperMD-codeblock HyperMD-codeblock-bg", [[EMBED, "hmd-codeblock"]]] },
			{ text: "```", line: ["HyperMD-codeblock HyperMD-codeblock-bg HyperMD-codeblock-end HyperMD-codeblock-end-bg", [["```", "formatting formatting-code-block"]]] },
		]);
		expect(look(n, [])).toEqual({ held: [], drawn: [] });
	});

	it("a marked block embed in an indented code block: no block, the code stays text", () => {
		const n = note([
			{ text: "Text.", line: ["", []] },
			{ text: "", line: ["", []] },
			{ text: `    ${EMBED}`, line: ["", [[`    ${EMBED}`, "hmd-indented-code"]]] },
		]);
		expect(look(n, [])).toEqual({ held: [], drawn: [] });
	});

	it("a marked block embed in the frontmatter: no block", () => {
		const n = note([
			{ text: "---", line: ["", [["---", "def hmd-frontmatter"]]] },
			{ text: `cover: ${EMBED}`, line: ["", [["cover", "atom hmd-frontmatter"], [`: ${EMBED}`, "hmd-frontmatter"]]] },
			{ text: "---", line: ["", [["---", "def hmd-frontmatter"]]] },
			{ text: "Text.", line: ["", []] },
		]);
		expect(look(n, [])).toEqual({ held: [], drawn: [] });
	});

	it("a marked block embed in a callout: no block, Obsidian's callout is whole", () => {
		const callout = "HyperMD-callout HyperMD-quote HyperMD-quote-1";
		const n = note([
			{ text: "> [!note]", line: [callout, [[">", "formatting formatting-quote formatting-quote-1 quote quote-1"], ["[!note]", "quote quote-1"]]] },
			{ text: `> ${EMBED}`, line: [callout, [[">", "formatting formatting-quote formatting-quote-1 quote quote-1"], ...embedTokens]] },
		]);
		const [from, to] = [0, n.doc.length];
		expect(look(n, [obsidianBlock("Obsidian's callout", from, to)])).toEqual({ held: [], drawn: [`Obsidian's callout ${n.doc}`] });
	});

	it("a marked block embed in a table: no block, Obsidian's table is whole", () => {
		const n = note([
			{ text: "| a |", line: ["HyperMD-table-row HyperMD-table-row-0", [["a", "hmd-table-sep"]]] },
			{ text: "| - |", line: ["HyperMD-table-row HyperMD-table-row-1", []] },
			{ text: `| ${EMBED} |`, line: ["HyperMD-table-row HyperMD-table-row-2", embedTokens] },
		]);
		expect(look(n, [obsidianBlock("Obsidian's table", 0, n.doc.length)])).toEqual({ held: [], drawn: [`Obsidian's table ${n.doc}`] });
	});

	it("a marked block embed in inline math: no block, Obsidian's math is whole", () => {
		const n = note([{ text: `Sum $${EMBED}$ here.`, line: ["", [["$", "formatting formatting-math formatting-math-begin keyword math"], [EMBED, "math"], ["$", "formatting formatting-math formatting-math-end keyword math"]]] }]);
		const [from, to] = between(n.doc, `$${EMBED}$`);
		expect(look(n, [obsidianInline("Obsidian's math", from, to)])).toEqual({ held: [], drawn: [`Obsidian's math $${EMBED}$`] });
	});

	it("a marked block embed in a math block: no block, Obsidian's math block is whole", () => {
		const n = note([
			{ text: "$$", line: ["HyperMD-math HyperMD-math-begin", [["$$", "formatting formatting-math formatting-math-begin keyword math math-block"]]] },
			{ text: EMBED, line: ["HyperMD-math", [[EMBED, "math math-block"]]] },
			{ text: "$$", line: ["HyperMD-math HyperMD-math-end", [["$$", "formatting formatting-math formatting-math-end keyword math math-block"]]] },
		]);
		expect(look(n, [obsidianBlock("Obsidian's math block", 0, n.doc.length)])).toEqual({ held: [], drawn: [`Obsidian's math block ${n.doc}`] });
	});

	it("a marked block embed on a quote line: no block, Obsidian's quote is whole", () => {
		const n = note([{ text: `> ${EMBED}`, line: ["HyperMD-quote HyperMD-quote-1", [[">", "formatting formatting-quote formatting-quote-1 quote quote-1"], ...embedTokens]] }]);
		const [from, to] = between(n.doc, EMBED);
		expect(inObsidiansOwnText(n.tree, from, to)).toBe(true);
		expect(look(n, [obsidianImageEmbed(from, to)])).toEqual({ held: [], drawn: [`Obsidian's image embed ${EMBED}`] });
	});

	it("a marked block embed on a callout's body line, marked a quote line and quote tokens only: no block", () => {
		const quote = "quote quote-1";
		const n = note([
			{ text: "> [!note]", line: ["HyperMD-callout HyperMD-quote HyperMD-quote-1", [[">", `formatting formatting-quote formatting-quote-1 ${quote}`], ["[!note]", quote]]] },
			{ text: `> ${EMBED}`, line: ["HyperMD-quote HyperMD-quote-1", [[">", `formatting formatting-quote formatting-quote-1 ${quote}`], ...embedTokens.map(([t, c]): Tok => [t, `${c} ${quote}`])]] },
		]);
		const [from, to] = between(n.doc, EMBED);
		expect(inObsidiansOwnText(n.tree, from, to)).toBe(true);
		expect(look(n, [obsidianImageEmbed(from, to)])).toEqual({ held: [], drawn: [`Obsidian's image embed ${EMBED}`] });
	});

	it("a marked block embed alone on its line in a %% comment: no block, the comment stays text", () => {
		const n = note([
			{ text: "%%", line: ["", [["%%", "comment formatting-comment"]]] },
			{ text: EMBED, line: ["", [[EMBED, "comment"]]] },
			{ text: "%%", line: ["", [["%%", "comment formatting-comment"]]] },
		]);
		const [from, to] = between(n.doc, EMBED);
		expect(inObsidiansOwnText(n.tree, from, to)).toBe(true);
		expect(look(n, [])).toEqual({ held: [], drawn: [] });
	});

	it("a marked block embed alone on its line in an html comment: no block, the comment stays text", () => {
		const n = note([
			{ text: "<!--", line: ["", [["<!--", "html-comment"]]] },
			{ text: EMBED, line: ["", [[EMBED, "html-comment"]]] },
			{ text: "-->", line: ["", [["-->", "html-comment"]]] },
		]);
		const [from, to] = between(n.doc, EMBED);
		expect(inObsidiansOwnText(n.tree, from, to)).toBe(true);
		expect(look(n, [])).toEqual({ held: [], drawn: [] });
	});

	it("a marked block embed right after a code span: the code span is not where the embed is", () => {
		const n = note([{ text: `Use \`x\`${EMBED}`, line: ["", [["`", "formatting formatting-code inline-code"], ["x", "inline-code"], ["`", "formatting formatting-code inline-code"], ...embedTokens]] }]);
		const [from, to] = between(n.doc, EMBED);
		expect(inObsidiansOwnText(n.tree, from, to)).toBe(false);
		expect(look(n, [obsidianInline("Obsidian's image embed", from, to)])).toEqual({ held: [], drawn: [`Obsidian's image embed ${EMBED}`] });
	});

	it("a marked block embed alone on a paragraph's line, spaces at either end: drawn as the block", () => {
		const n = note([
			{ text: "Text.", line: ["", []] },
			{ text: `  ${EMBED} `, line: ["", embedTokens] },
		]);
		const [from, to] = between(n.doc, EMBED);
		expect(look(n, [obsidianImageEmbed(from, to)])).toEqual({ held: [EMBED], drawn: [`the block ${EMBED}`] });
	});

	it("a marked block embed the parse has not reached yet: no block until it has", () => {
		const text = `Text.\n\n${EMBED}`;
		const lines = text.split("\n").map((t) => ({ text: t, line: ["", t === EMBED ? embedTokens : []] as Line }));
		const n = note(lines, text.indexOf(EMBED) + 2);
		const [from, to] = between(n.doc, EMBED);
		expect(look(n, [obsidianImageEmbed(from, to)])).toEqual({ held: [], drawn: [`Obsidian's image embed ${EMBED}`] });
	});
});
