import { Language, defineLanguageFacet, ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState, StateField, type Extension } from "@codemirror/state";
import { NodeType, Parser, Tree, type Input, type PartialParse } from "@lezer/common";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import { editorInfoField, editorLivePreviewField } from "obsidian";
import { blockEmbedField, type BlockEmbedHost } from "../../src/blocks/BlockEmbedExtension";
import { BLOCK, MARKED, drawn, heldText, obsidianImageEmbed } from "../../src/blocks/blockEmbedDrawRig.test.util";
import { emptyPage, type PageData } from "../../src/model/PageData";

vi.mock("obsidian", async (importOriginal) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	return { ...(await importOriginal<object>()), editorInfoField: field({ file: { path: "note.md" } }), editorLivePreviewField: field(true) };
});

const EMBED = `![[${BLOCK}]]`;
const DOC = `Text before the block.\n\n${EMBED}\n\nText after the block.`;
const AT = DOC.indexOf(EMBED);

function blockPage(pageId: string): PageData {
	const page = emptyPage(pageId);
	page.surface = "block";
	page.blockBox = { width: 600, height: 72 };
	return page;
}

let top: NodeType | undefined;

class ShortParser extends Parser {
	constructor(
		private readonly shortOf: number,
		public goOn = false
	) {
		super();
	}

	createParse(input: Input): PartialParse {
		top ??= NodeType.define({ id: 0, top: true });
		const type = top;
		const parser = this;
		let stoppedAt: number | null = null;
		return {
			get parsedPos(): number {
				return parser.goOn ? input.length : parser.shortOf;
			},
			get stoppedAt(): number | null {
				return stoppedAt;
			},
			stopAt(pos: number): void {
				stoppedAt = pos;
			},
			advance(): Tree | null {
				if (stoppedAt !== null) return new Tree(type, [], [], stoppedAt);
				return parser.goOn ? new Tree(type, [], [], input.length) : null;
			},
		};
	}
}

const host = { noteFor: () => "note.md", resolveSvg: (link: string) => link } as unknown as BlockEmbedHost;

function noteState(parser: Parser, livePreview = true): { state: EditorState; field: ReturnType<typeof blockEmbedField> } {
	const own = StateField.define<DecorationSet>({
		create: () => Decoration.set([obsidianImageEmbed(AT, AT + EMBED.length)]),
		update: (set, tr) => set.map(tr.changes),
		provide: (f) => EditorView.decorations.from(f),
	});
	const field = blockEmbedField(host, { peek: (path) => MARKED[path] ?? null, pageOf: (pageId) => blockPage(pageId) });
	const language = new Language(defineLanguageFacet(), parser, [], "note");
	const lp: Extension = livePreview ? editorLivePreviewField : editorLivePreviewField.init(() => false);
	const state = EditorState.create({ doc: DOC, extensions: [editorInfoField, lp, language.extension, own, field] });
	return { state, field };
}

describe("the block field reads Live Preview and the parse from the state alone", () => {
	it("with Live Preview off (Source mode), no block: Obsidian's embed is drawn; with it on, the block is", () => {
		const on = noteState(new ShortParser(DOC.length, true));
		expect({ held: heldText(on.state, on.field), drawn: drawn(on.state) }, "precondition: in Live Preview the block is drawn").toEqual({
			held: [EMBED],
			drawn: [`the block ${EMBED}`],
		});
		const off = noteState(new ShortParser(DOC.length, true), false);
		expect({ held: heldText(off.state, off.field), drawn: drawn(off.state) }).toEqual({ held: [], drawn: [`Obsidian's image embed ${EMBED}`] });
	});

	it("an embed the parse has not reached: no block; once the parse reaches it, with no edit, the block is drawn", () => {
		const parser = new ShortParser(AT + 2);
		const { state, field } = noteState(parser);
		expect(syntaxTree(state).length, "precondition: the parse stopped short of the embed").toBeLessThan(AT + EMBED.length);
		expect({ held: heldText(state, field), drawn: drawn(state) }).toEqual({ held: [], drawn: [`Obsidian's image embed ${EMBED}`] });
		parser.goOn = true;
		expect(ensureSyntaxTree(state, DOC.length, 50), "precondition: the parse reached the end").not.toBeNull();
		const next = state.update({}).state;
		expect(syntaxTree(next).length, "precondition: the next state holds the whole tree").toBe(DOC.length);
		expect({ held: heldText(next, field), drawn: drawn(next) }).toEqual({ held: [EMBED], drawn: [`the block ${EMBED}`] });
	});
});
