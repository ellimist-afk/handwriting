import type { EditorState, TransactionSpec } from "@codemirror/state";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { svgEmbedsIn } from "./BlockEmbed";
import { BLOCK, heldText, noteState } from "./blockEmbedDrawRig.test.util";

vi.mock("obsidian", async (importOriginal) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	return { ...(await importOriginal<object>()), editorInfoField: field({ file: { path: "note.md" } }), editorLivePreviewField: field(true) };
});

vi.mock("./BlockEmbed", async (importOriginal) => {
	const real = await importOriginal<typeof import("./BlockEmbed")>();
	return { ...real, svgEmbedsIn: vi.fn(real.svgEmbedsIn) };
});

const EMBED = `![[${BLOCK}]]`;
const LINES = ["# Note", "", EMBED, "", ...Array.from({ length: 200 }, (_, i) => `Line ${i} of the note, with a few words on it.`), "", EMBED];
const DOC = LINES.join("\n");
const read = vi.mocked(svgEmbedsIn);

const charsRead = (): number => read.mock.calls.reduce((n, [text]) => n + text.length, 0);

function blocksAt(state: EditorState, field: ReturnType<typeof noteState>["field"]): number[] {
	const out: number[] = [];
	state.field(field).blocks.between(0, state.doc.length, (from) => void out.push(from));
	return out;
}

const fresh = (state: EditorState): string[] => {
	const n = noteState({ doc: state.doc.toString() });
	return heldText(n.state, n.field);
};

beforeEach(() => {
	read.mockClear();
});

describe("the blocks as the note's text changes", () => {
	it("typing on a line reads that line again and the known embeds, never the note, and the blocks move with the text", () => {
		const { state, field } = noteState({ doc: DOC });
		expect(blocksAt(state, field), "precondition: both embeds drawn").toEqual([DOC.indexOf(EMBED), DOC.lastIndexOf(EMBED)]);
		expect(charsRead(), "precondition: the whole note is read once when the editor opens").toBeGreaterThanOrEqual(DOC.length);
		const line = state.doc.line(10);
		read.mockClear();
		const typed = state.update({ changes: { from: line.from, insert: "Typed. " } }).state;
		expect(charsRead(), "the touched line and the two known embeds").toBeLessThanOrEqual(typed.doc.line(10).length + 2 * EMBED.length);
		expect(blocksAt(typed, field), "the block above stays; the one below moves by what was typed").toEqual([DOC.indexOf(EMBED), DOC.lastIndexOf(EMBED) + "Typed. ".length]);
	});

	it("an embed typed on a line of its own is drawn, and one whose line is deleted is gone", () => {
		const n = noteState({ doc: DOC });
		let state = n.state;
		const at = state.doc.line(20).to;
		state = state.update({ changes: { from: at, insert: `\n${EMBED}` } }).state;
		expect(heldText(state, n.field), "the typed embed is drawn").toEqual([EMBED, EMBED, EMBED]);
		const first = state.doc.line(3);
		state = state.update({ changes: { from: first.from - 1, to: first.to } }).state;
		expect(heldText(state, n.field), "the deleted line's embed is gone").toEqual([EMBED, EMBED]);
		expect(heldText(state, n.field)).toEqual(fresh(state));
	});

	it("text typed onto an embed's line leaves it to Obsidian, and taking it off draws the block again", () => {
		const n = noteState({ doc: DOC });
		const at = DOC.indexOf(EMBED);
		const beside = n.state.update({ changes: { from: at, insert: "See " } }).state;
		expect(blocksAt(beside, n.field), "text before it on its line: only the other embed is drawn").toEqual([beside.doc.toString().lastIndexOf(EMBED)]);
		const back = beside.update({ changes: { from: at, to: at + 4 } }).state;
		expect(blocksAt(back, n.field), "alone on its line again: drawn").toEqual([DOC.indexOf(EMBED), DOC.lastIndexOf(EMBED)]);
	});

	it("the cursor moved onto an embed leaves it to Obsidian, and moved off draws the block again", () => {
		const n = noteState({ doc: DOC });
		const at = DOC.indexOf(EMBED) + 3;
		const on = n.state.update({ selection: { anchor: at } }).state;
		expect(blocksAt(on, n.field), "the cursor on the first embed").toEqual([DOC.lastIndexOf(EMBED)]);
		const off = on.update({ selection: { anchor: 0 } }).state;
		expect(blocksAt(off, n.field), "the cursor off it").toEqual([DOC.indexOf(EMBED), DOC.lastIndexOf(EMBED)]);
	});

	it("after each of many changes, the field holds what a fresh read of the whole note holds", () => {
		const n = noteState({ doc: DOC });
		let state = n.state;
		const edits: ((s: EditorState) => TransactionSpec)[] = [
			(s) => ({ changes: { from: s.doc.line(1).to, to: s.doc.line(3).from } }),
			(s) => ({ changes: { from: s.doc.toString().indexOf(EMBED), insert: "\n" } }),
			(s) => ({ changes: { from: s.doc.line(30).to, insert: "\n![[note.blo" } }),
			(s) => ({ changes: { from: s.doc.line(31).to, insert: "ck1.svg]]" } }),
			(s) => ({ changes: { from: s.doc.line(100).from, to: s.doc.length } }),
			(s) => {
				const text = s.doc.toString();
				const a = text.indexOf(EMBED);
				const b = text.lastIndexOf(EMBED);
				return { changes: [{ from: a + 4, insert: "x" }, { from: b, insert: "  " }] };
			},
			(s) => ({ changes: { from: 0, to: s.doc.length, insert: DOC } }),
		];
		for (const [i, edit] of edits.entries()) {
			state = state.update(edit(state)).state;
			expect(heldText(state, n.field), `after change ${i + 1}`).toEqual(fresh(state));
		}
		expect(heldText(state, n.field), "precondition: the last change put the note back").toEqual([EMBED, EMBED]);
	});
});
