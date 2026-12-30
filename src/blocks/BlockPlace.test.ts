import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { history, isolateHistory, undo } from "@codemirror/commands";
import { blockPlacement } from "./BlockPlace";

const EMBED = "![[Note.block1.svg]]";
const CURSOR = "^";

function placed(marked: string, embed = EMBED): string {
	const cursor = marked.indexOf(CURSOR);
	const text = marked.slice(0, cursor) + marked.slice(cursor + 1);
	const p = blockPlacement(text, cursor, embed);
	return text.slice(0, p.from) + p.insert + text.slice(p.to);
}

function linesKept(before: string, after: string): boolean {
	const out = after.split("\n");
	let i = 0;
	for (const line of before.split("\n")) {
		while (i < out.length && out[i] !== line) i++;
		if (i === out.length) return false;
		i++;
	}
	return true;
}

describe("a new handwriting block goes below the cursor's paragraph", () => {
	it("cursor mid-line: after the paragraph's last line, no line split", () => {
		const before = "Intro\n\nOne two ^three\nfour five\n\nAfter";
		const after = placed(before);
		expect(after).toBe(`Intro\n\nOne two three\nfour five\n\n${EMBED}\n\nAfter`);
		expect(linesKept(before.replace(CURSOR, ""), after)).toBe(true);
	});

	it("a paragraph that ends the note with no final newline: none is added", () => {
		expect(placed("Al^pha\nbeta")).toBe(`Alpha\nbeta\n\n${EMBED}`);
	});

	it("a note that ends in a newline keeps just that one newline below the block", () => {
		expect(placed("Al^pha\n")).toBe(`Alpha\n\n${EMBED}\n`);
	});
});

describe("a blank cursor line takes the block", () => {
	it("a blank line between two paragraphs: the block is there, with a blank line added above and below", () => {
		expect(placed("one\n^\ntwo")).toBe(`one\n\n${EMBED}\n\ntwo`);
	});

	it("a blank line with blank lines round it: nothing added", () => {
		expect(placed("one\n\n^\n\ntwo")).toBe(`one\n\n${EMBED}\n\ntwo`);
	});

	it("an empty note: the block alone", () => {
		expect(placed("^")).toBe(EMBED);
	});

	it("the empty last line of a note: one blank line added above", () => {
		expect(placed("one\n^")).toBe(`one\n\n${EMBED}`);
	});
});

describe("lists, tables, quotes, callouts, code fences and the frontmatter", () => {
	it("a list: after its last item", () => {
		expect(placed("- a^\n- b\n  - c\n\nnext")).toBe(`- a\n- b\n  - c\n\n${EMBED}\n\nnext`);
	});

	it("a table: after its last row", () => {
		expect(placed("| a | b |\n| - | - |\n| 1^ | 2 |\n\nx")).toBe(`| a | b |\n| - | - |\n| 1 | 2 |\n\n${EMBED}\n\nx`);
	});

	it("a quote: after its last line, a lazy line included", () => {
		expect(placed("> one^\n> two\nafter")).toBe(`> one\n> two\nafter\n\n${EMBED}`);
	});

	it("a callout: after its last line, a heading right under it gets a blank line", () => {
		expect(placed("> [!note]\n> bo^dy\n# Next")).toBe(`> [!note]\n> body\n\n${EMBED}\n\n# Next`);
	});

	it("inside a code fence: after its closing line", () => {
		expect(placed("```js\nlet a^;\n```\nafter")).toBe(`\`\`\`js\nlet a;\n\`\`\`\n\n${EMBED}\n\nafter`);
	});

	it("on a code fence's opening line: after its closing line", () => {
		expect(placed("~~~^\nx\n~~~")).toBe(`~~~\nx\n~~~\n\n${EMBED}`);
	});

	it("a blank line inside a code fence is not taken", () => {
		expect(placed("```\na\n^\nb\n```")).toBe(`\`\`\`\na\n\nb\n\`\`\`\n\n${EMBED}`);
	});

	it("a paragraph that a fence follows with no blank line: the block goes between them", () => {
		expect(placed("te^xt\n```\ncode\n```")).toBe(`text\n\n${EMBED}\n\n\`\`\`\ncode\n\`\`\``);
	});

	it("inside the frontmatter: after its closing line", () => {
		expect(placed("---\ntags: [^a]\n---\nBody")).toBe(`---\ntags: [a]\n---\n\n${EMBED}\n\nBody`);
	});

	it("a blank line inside the frontmatter is not taken", () => {
		expect(placed("---\n^\n---\n\nBody")).toBe(`---\n\n---\n\n${EMBED}\n\nBody`);
	});
});

describe("an existing block's embed line", () => {
	it("the new block goes after it, on its own line", () => {
		expect(placed("![[Note.bl^ock1.svg]]\n\nmore", "NEW")).toBe("![[Note.block1.svg]]\n\nNEW\n\nmore");
	});

	it("an embed line with text right under it: the block goes between them", () => {
		expect(placed("![[a.svg^]]\nwords", "NEW")).toBe("![[a.svg]]\n\nNEW\n\nwords");
	});

	it("a heading is a line of its own", () => {
		expect(placed("# Ti^tle\nText")).toBe(`# Title\n\n${EMBED}\n\nText`);
	});
});

describe("one undo", () => {
	it("takes out every inserted character, byte-same as before", () => {
		const before = "---\nhandwriting-page-id: abc\n---\nOne\ntwo\nthree";
		let state = EditorState.create({ doc: before, extensions: [history()], selection: { anchor: before.indexOf("two") + 1 } });
		const p = blockPlacement(state.doc.toString(), state.selection.main.head, EMBED);
		state = state.update({ changes: p, annotations: isolateHistory.of("full") }).state;
		expect(state.doc.toString()).toBe(`${before}\n\n${EMBED}`);
		let undone = state;
		expect(undo({ state, dispatch: (tr) => (undone = tr.state) })).toBe(true);
		expect(undone.doc.toString()).toBe(before);
	});
});
