import { Language, defineLanguageFacet } from "@codemirror/language";
import { EditorState, RangeSet, StateField, type Extension, type Range } from "@codemirror/state";
import { NodeType, Parser, Tree, type Input, type PartialParse } from "@lezer/common";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { editorInfoField, editorLivePreviewField } from "obsidian";
import type { SvgCopyMarker } from "../ink/SvgExport";
import { emptyPage, type PageData } from "../model/PageData";
import { svgEmbedsIn } from "./BlockEmbed";
import { BlockInkWidget, blockEmbedField, type BlockEmbedHost, type BlockReads, type HeldBlocks } from "./BlockEmbedExtension";

export class Named extends WidgetType {
	constructor(readonly name: string) {
		super();
	}

	eq(other: Named): boolean {
		return other.name === this.name;
	}

	toDOM(): HTMLElement {
		throw new Error("nothing is drawn here");
	}
}

export function obsidianImageEmbed(from: number, to: number): Range<Decoration> {
	return Decoration.replace({ widget: new Named("Obsidian's image embed"), block: true }).range(from, to);
}

export function obsidianImageEmbeds(doc: string): Range<Decoration>[] {
	return svgEmbedsIn(doc).map((e) => obsidianImageEmbed(e.from, e.to));
}

export function obsidianInline(name: string, from: number, to: number): Range<Decoration> {
	return Decoration.replace({ widget: new Named(name) }).range(from, to);
}

export function obsidianBlock(name: string, from: number, to: number): Range<Decoration> {
	return Decoration.replace({ widget: new Named(name), block: true }).range(from, to);
}

export const NOTE_ID = "6128f6fb-7e34-43f0-8a01-a8b1e74098b9";
export const BLOCK = "note.block1.svg";
export const MARKED: Record<string, SvgCopyMarker | null> = { [BLOCK]: { pageId: `${NOTE_ID}.block1`, stamp: "1:2:3" } };

export function blockPage(pageId: string): PageData {
	const page = emptyPage(pageId);
	page.surface = "block";
	page.blockBox = { width: 600, height: 72 };
	return page;
}

const host = { noteFor: () => "note.md", resolveSvg: (link: string) => link } as unknown as BlockEmbedHost;

let documentType: NodeType | undefined;

class TreeParser extends Parser {
	constructor(private readonly tree: Tree | undefined) {
		super();
	}

	createParse(input: Input): PartialParse {
		documentType ??= NodeType.define({ id: 0, top: true });
		const tree = this.tree ?? new Tree(documentType, [], [], input.length);
		return { advance: () => tree, parsedPos: tree.length, stopAt: () => undefined, stoppedAt: null };
	}
}

export interface Note {
	doc: string;
	obsidian?: readonly Range<Decoration>[];
	marks?: Record<string, SvgCopyMarker | null>;
	selection?: { from: number; to: number };
	tree?: Tree;
	reads?: Partial<BlockReads>;
}

export function noteLanguage(tree?: Tree): Extension {
	return new Language(defineLanguageFacet(), new TreeParser(tree), [], "note").extension;
}

export function noteState(n: Note): { state: EditorState; field: StateField<HeldBlocks> } {
	const own = StateField.define<DecorationSet>({
		create: () => Decoration.set([...(n.obsidian ?? [])], true),
		update: (set, tr) => set.map(tr.changes),
		provide: (f) => EditorView.decorations.from(f),
	});
	const marks = n.marks ?? MARKED;
	const field = blockEmbedField(host, { peek: (path) => marks[path] ?? null, pageOf: (pageId) => blockPage(pageId), ...n.reads });
	const state = EditorState.create({
		doc: n.doc,
		selection: n.selection && { anchor: n.selection.from, head: n.selection.to },
		extensions: [editorInfoField, editorLivePreviewField, noteLanguage(n.tree), own, field],
	});
	return { state, field };
}

export function drawn(state: EditorState): string[] {
	const doc = state.doc.toString();
	const view = { state } as unknown as EditorView;
	const sources = state.facet(EditorView.decorations).map((s) => (typeof s === "function" ? s(view) : s));
	const out: string[] = [];
	RangeSet.spans(sources, 0, doc.length, {
		span() {},
		point(from, to, value) {
			const widget = (value as Decoration & { widget?: WidgetType }).widget;
			const name = widget instanceof Named ? widget.name : widget instanceof BlockInkWidget ? "the block" : "?";
			out.push(`${name} ${doc.slice(from, to)}`);
		},
	});
	return out;
}

export function heldText(state: EditorState, field: StateField<HeldBlocks>): string[] {
	const doc = state.doc.toString();
	const out: string[] = [];
	state.field(field).blocks.between(0, doc.length, (from, to) => void out.push(doc.slice(from, to)));
	return out;
}

export function look(n: Note): { held: string[]; drawn: string[] } {
	const { state, field } = noteState(n);
	return { held: heldText(state, field), drawn: drawn(state) };
}
